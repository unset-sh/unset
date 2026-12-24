// An ending in which one step fails: whoever loses access is taken off every list that can still be reached, the ending
// is not finished until all of it is done, and what a failed read did not say is not taken for a no.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createGraph } from "./graph.ts";
import { A, B, C, inboxOf, underWay, world } from "./test-world.ts";
import { ANSWER, BLOCK, DELIVERY, FOLLOW, FRIEND, MUTE, NOTICE, type Failure } from "./types.ts";

type World = ReturnType<typeof world>;
type Lists = World["ports"]["members"];
const LISTS = ["followers", "friends", "chosen"] as const;
const WAITING = { ok: true, value: { waiting: true } } as const;
const failing = (failure: Failure) => Promise.resolve({ ok: false as const, failure: failure as "failed" });
const on = (w: World, owner: Did, other: Did) =>
  LISTS.filter((type) => w.list(owner, `sh.unset.space.${type}`).has(other));
const record = (w: World, did: Did, collection: string, rkey: string) => w.own.get(`${did} ${collection} ${rkey}`);
const unfinished = async (w: World) =>
  (await w.ports.ended.between(A, B)).flatMap((row) => ("state" in row ? [row.action] : []));
const told = (w: World, from: Did, to: Did) =>
  [...w.spaces]
    .filter(([key]) => key.startsWith(`${inboxOf(to)} ${from} ${NOTICE} `))
    .map(([, value]) => (value as { kind: string }).kind);
const visits = async (w: World) => {
  for (const did of [A, B, A, B]) await w.graph.reconcile(did);
};

/** Has `name` of `port` answer `failure` where `when` says so, until what this answers is called. */
function breaks<P extends object, K extends keyof P>(
  port: P,
  name: K,
  when: (...args: never[]) => boolean,
  failure: Failure = "pds_unreachable",
): () => void {
  const real = port[name] as (...args: never[]) => unknown;
  port[name] = ((...args: never[]) => (when(...args) ? failing(failure) : real.apply(port, args))) as P[K];
  return () => void (port[name] = real as P[K]);
}
const listOf = (owner: Did, type: string) => (did: Did, space: string) =>
  did === owner && space === `sh.unset.space.${type}`;

/** A and B are friends and follow each other, and A chose B. */
async function close() {
  const w = world();
  await w.graph.ask(A, B, "follow");
  await w.graph.ask(B, A, "follow");
  await w.graph.ask(B, A, "friend");
  await w.graph.answer(A, B, true);
  await w.graph.choose(A, B, true);
  await visits(w);
  expect([on(w, A, B), on(w, B, A)]).toEqual([[...LISTS], ["followers", "friends"]]);
  return w;
}

describe.each(["pds_unreachable", "failed"] as const)("a list that cannot be changed (%s)", (failure) => {
  test.each(LISTS)("%s: a block takes the person off the others, and ends once it can be", async (type) => {
    const w = await close();
    const mend = breaks(w.ports.members, "remove", listOf(A, type), failure);
    expect(await w.graph.block(A, B)).toEqual(WAITING);
    expect(on(w, A, B)).toEqual([type]);
    expect(w.list(A, "barred").has(B)).toBe(true);
    // The member's own place on the other's list goes as well.
    expect(on(w, B, A)).not.toContain("followers");
    await visits(w);
    expect(on(w, A, B)).toEqual([type]);
    expect(await unfinished(w)).toContain("block");
    mend();
    await visits(w);
    expect([on(w, A, B), await unfinished(w)]).toEqual([[], []]);
    expect(told(w, A, B)).toContain("follower-removed");
  });

  test.each(LISTS)("%s: a visit takes someone another app blocked off the others", async (type) => {
    const w = await close();
    w.own.set(`${A} ${BLOCK} ${B}`, {
      $type: BLOCK,
      subject: B,
      createdAt: "2026-12-02T01:00:00Z",
    });
    const mend = breaks(w.ports.members, "remove", listOf(A, type), failure);
    expect(await w.graph.reconcile(A)).toMatchObject({ ok: false });
    expect([on(w, A, B), w.list(A, "barred").has(B)]).toEqual([[type], true]);
    mend();
    await visits(w);
    expect(on(w, A, B)).toEqual([]);
  });

  test("whom another app blocked is off every list when the mutes cannot be read", async () => {
    const w = await close();
    w.own.set(`${A} ${BLOCK} ${B}`, {
      $type: BLOCK,
      subject: B,
      createdAt: "2026-12-02T01:00:00Z",
    });
    breaks(w.ports.own, "list", (_did: Did, collection: string) => collection === MUTE, failure);
    expect(await w.graph.reconcile(A)).toMatchObject({ ok: false });
    expect([on(w, A, B), w.list(A, "barred").has(B)]).toEqual([[], true]);
  });

  test("an ending another person left is taken in when the mutes cannot be read", async () => {
    const w = await close();
    const { requestId } = record(w, B, FRIEND, A) as { requestId: string };
    const about = {
      subject: A,
      kind: "friend-ended",
      createdAt: "2026-12-02T01:00:00Z",
      requestId,
    };
    w.spaces.set(`${inboxOf(A)} ${B} ${NOTICE} theirs`, { $type: NOTICE, ...about });
    breaks(w.ports.own, "list", (_did: Did, collection: string) => collection === MUTE, failure);
    await w.graph.reconcile(A);
    expect(on(w, A, B)).not.toContain("friends");
    expect(record(w, A, FRIEND, B)).toMatchObject({ state: "ended" });
  });

  test("a block takes the person off every list when the inbox takes no one more", async () => {
    const w = await close();
    breaks(w.ports.members, "bar", () => true, failure);
    expect(await w.graph.block(A, B)).toEqual(WAITING);
    expect([on(w, A, B), on(w, B, A)]).toEqual([[], ["friends"]]);
  });

  test("a visit takes someone another app blocked off the lists when the inbox cannot be reached", async () => {
    const w = await close();
    w.own.set(`${A} ${BLOCK} ${B}`, {
      $type: BLOCK,
      subject: B,
      createdAt: "2026-12-02T01:00:00Z",
    });
    breaks(w.ports.members, "ensure", () => true, failure);
    expect(await w.graph.reconcile(A)).toMatchObject({ ok: false });
    expect([on(w, A, B), w.list(A, "barred").has(B)]).toEqual([[], true]);
  });

  test("a visit goes on to the next ending in the journal when one cannot be finished", async () => {
    const w = world();
    for (const other of [B, C]) {
      await w.graph.ask(other, A, "friend");
      await w.graph.answer(A, other, true);
      w.own.set(`${A} ${DELIVERY} end-${other}`, {
        $type: DELIVERY,
        subject: other,
        kind: "friend-ended",
        createdAt: "2026-12-02T01:00:00Z",
        requestId: (record(w, A, FRIEND, other) as { requestId: string }).requestId,
      });
    }
    breaks(
      w.ports.own,
      "put",
      (_did: Did, collection: string, rkey: string) => collection === FRIEND && rkey === B,
      failure,
    );
    await w.graph.reconcile(A);
    expect([on(w, A, B), on(w, A, C)]).toEqual([[], []]);
    expect(record(w, A, FRIEND, C)).toMatchObject({ state: "ended" });
  });
});

describe("the member's own records cannot be brought in line", () => {
  test.each(["friend", "follow"] as const)("ending a %s takes the person off the list all the same", async (kind) => {
    const w = await close();
    const mend = breaks(w.ports.own, "refuseLate", () => true);
    expect(await w.graph.end(A, B, kind)).toEqual(WAITING);
    const [owner, other, type] = kind === "friend" ? ([A, B, "friends"] as const) : ([B, A, "followers"] as const);
    expect(on(w, owner, other)).not.toContain(type);
    mend();
    await visits(w);
    expect(await unfinished(w)).toEqual([]);
    expect(told(w, A, B)).toContain(kind === "friend" ? "friend-ended" : "follow-ended");
  });

  test("an unfollow asks the other's server too, where that is not ours", async () => {
    const w = await close();
    Object.assign(w.ports, { isElsewhere: () => Promise.resolve(true) });
    breaks(w.ports.own, "refuseLate", () => true);
    await w.graph.end(A, B, "follow");
    expect(on(w, B, A)).toEqual(["friends"]);
  });
});

describe("an unfollow whose request cannot be taken out of the other's inbox", () => {
  test.each([false, true])("leaves their list all the same (private space open: %p)", async (open) => {
    const w = await close();
    if (open) w.open.add(A);
    let away = true;
    const { foreign } = w.ports;
    const remove: typeof foreign.remove = (...asked) =>
      away && asked[1] === inboxOf(B) ? failing("pds_unreachable") : foreign.remove(...asked);
    const graph = createGraph({ ...w.ports, foreign: { ...foreign, remove } });
    expect(await graph.end(A, B, "follow")).toEqual(WAITING);
    expect(on(w, B, A)).toEqual(["friends"]);
    away = false;
    w.open.delete(A);
    for (const did of [A, B, A, B]) await graph.reconcile(did);
    expect([record(w, A, FOLLOW, B), await unfinished(w)]).toEqual([undefined, []]);
    expect(told(w, A, B)).toContain("follow-ended");
  });
});

describe("a block whose notice does not arrive", () => {
  const away = (w: World, failure: Failure = "pds_unreachable") =>
    breaks(w.ports.foreign, "put", (_did: Did, _space: string, collection: string) => collection === NOTICE, failure);

  test("holds, and the follower is told once their server answers", async () => {
    const w = await close();
    const back = away(w);
    expect(await w.graph.block(A, B)).toEqual(WAITING);
    expect([on(w, A, B), record(w, A, BLOCK, B)]).toMatchObject([[], { subject: B }]);
    await visits(w);
    expect(await unfinished(w)).toContain("block");
    back();
    await visits(w);
    expect(await unfinished(w)).toEqual([]);
    expect(told(w, A, B)).toContain("follower-removed");
  });

  test("is over when their inbox refuses it", async () => {
    const w = await close();
    away(w, "failed");
    await w.graph.block(A, B);
    await visits(w);
    expect(await unfinished(w)).not.toContain("block");
  });

  test("can be lifted meanwhile, and lets nobody back in", async () => {
    const w = await close();
    const back = away(w);
    await w.graph.block(A, B);
    back();
    const again = breaks(
      w.ports.foreign,
      "put",
      (_did: Did, _space: string, _collection: string, _rkey: string, value: unknown) =>
        (value as { kind?: string }).kind === "follower-removed",
    );
    await visits(w);
    expect(await unfinished(w)).toEqual(["block"]);
    expect(await w.graph.unblock(A, B)).toMatchObject({ ok: true });
    expect([record(w, A, BLOCK, B), await unfinished(w), on(w, A, B)]).toEqual([undefined, [], []]);
    again();
  });

  test("a follower is told too when the list could not be read", async () => {
    const w = await close();
    const mend = breaks(w.ports.members, "list", listOf(A, "followers"));
    await w.graph.block(A, B);
    expect(on(w, A, B)).toEqual([]);
    mend();
    await visits(w);
    expect(told(w, A, B)).toContain("follower-removed");
  });

  test("someone who did not follow is not told when the list could not be read", async () => {
    const w = world();
    breaks(w.ports.members, "list", listOf(A, "followers"));
    await w.graph.block(A, B);
    expect(told(w, A, B)).toEqual([]);
  });

  /** Neither the list nor the other person's own record says whether they followed, until this is called. */
  const unknown = (w: World) => {
    const list = breaks(w.ports.members, "list", listOf(A, "followers"));
    const follow = breaks(w.ports.own, "get", (did: Did, kind: string) => did === B && kind === FOLLOW);
    return () => (list(), follow());
  };

  test("waits while nothing says whether they followed, and a follower is told once it does", async () => {
    const w = await close();
    const mend = unknown(w);
    expect(await w.graph.block(A, B)).toEqual(WAITING);
    await w.graph.reconcile(A);
    expect(on(w, A, B)).toEqual([]);
    expect(told(w, A, B)).not.toContain("follower-removed");
    expect(await unfinished(w)).toContain("block");
    mend();
    await visits(w);
    expect(await unfinished(w)).toEqual([]);
    expect(told(w, A, B)).toContain("follower-removed");
  });

  test("waits while nothing says whether they followed, and nobody else is told once it does", async () => {
    const w = world();
    const mend = unknown(w);
    expect(await w.graph.block(A, B)).toEqual(WAITING);
    mend();
    await visits(w);
    expect([told(w, A, B), await unfinished(w)]).toEqual([[], []]);
  });

  test("is not forgotten when the process stops after the removal, and could not note it before", async () => {
    const w = await close();
    Object.assign(w.ports.ended, { tellLater: () => Promise.reject(new Error("no database")) });
    // It takes them off the list, and nothing after that is carried out.
    const stopped = breaks(w.ports.own, "put", (_did: Did, collection: string) => collection === BLOCK);
    await w.graph.block(A, B);
    expect(on(w, A, B)).toEqual([]);
    expect(told(w, A, B)).not.toContain("follower-removed");
    stopped();
    await visits(w);
    expect(told(w, A, B)).toContain("follower-removed");
  });
});

describe("the notice of a request that is answered", () => {
  const LINE = `friend_request ${B} -> ${A}`;
  /** The list of notifications cannot be changed until this is called. */
  const stuck = (w: World) => {
    const { untell } = w.ports;
    Object.assign(w.ports, { untell: () => Promise.reject(new Error("away")) });
    return () => void Object.assign(w.ports, { untell });
  };

  test("goes with a later visit when it could not be taken back with a request the friendship settles", async () => {
    const w = await close();
    w.spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.friendRequest self`, {
      $type: "sh.unset.graph.friendRequest",
      subject: A,
      createdAt: "2026-12-02T00:00:00Z",
      requestId: "crossed",
    });
    w.told.push(LINE);
    const mend = stuck(w);
    await w.graph.inbox(A);
    expect(w.told).toContain(LINE);
    mend();
    await w.graph.reconcile(A);
    expect(w.told).not.toContain(LINE);
    expect(record(w, A, ANSWER, `friend:${B}`)).toMatchObject({
      answer: "approved",
      requestId: "crossed",
    });
  });

  test.each([true, false])(
    "goes with a later visit when it could not be taken back with the answer %p",
    async (yes) => {
      const w = world();
      await w.graph.ask(B, A, "friend");
      expect(w.told).toContain(LINE);
      const mend = stuck(w);
      await w.graph.answer(A, B, yes);
      expect(on(w, A, B)).toEqual(yes ? ["friends"] : []);
      expect(w.told).toContain(LINE);
      mend();
      await visits(w);
      expect(w.told).not.toContain(LINE);
    },
  );

  test("goes with a later visit when it could not be taken back with a request withdrawn", async () => {
    const w = world();
    await w.graph.ask(B, A, "friend");
    const mend = stuck(w);
    await w.graph.end(B, A, "friend");
    expect(w.told).toContain(LINE);
    mend();
    await visits(w);
    expect(w.told).not.toContain(LINE);
  });
});

test("a no is not said while the member's own records do not say whether the two are friends", async () => {
  const w = await close();
  w.spaces.set(`${inboxOf(A)} ${B} sh.unset.graph.friendRequest self`, {
    $type: "sh.unset.graph.friendRequest",
    subject: A,
    createdAt: "2026-12-02T00:00:59Z",
    requestId: "old",
  });
  // The first look at the friendship fails, and every later one works.
  let looks = 0;
  breaks(
    w.ports.own,
    "get",
    (did: Did, collection: string, rkey: string) =>
      did === A && collection === FRIEND && rkey === B ? (looks += 1) === 1 : false,
    "failed",
  );
  expect(await w.graph.answer(A, B, false)).toEqual({ ok: false, failure: "failed" });
  expect(on(w, A, B)).toEqual([...LISTS]);
  expect(record(w, A, FRIEND, B)).toMatchObject({ state: "accepted" });
  expect(await w.graph.answer(A, B, false)).toEqual({ ok: false, failure: "already_friends" });
});

test("someone blocked while they follow is taken off with the next visit when that failed at once", async () => {
  const w = world();
  const add: Lists["add"] = w.ports.members.add.bind(w.ports.members);
  w.ports.members.add = async (did, type, dids) => {
    const added = await add(did, type, dids);
    // Another app blocks them just after the follow was let in.
    w.own.set(`${A} ${BLOCK} ${B}`, {
      $type: BLOCK,
      subject: B,
      createdAt: "2026-12-02T01:00:00Z",
    });
    return added;
  };
  const mend = breaks(w.ports.members, "remove", listOf(A, "followers"));
  await w.graph.ask(B, A, "follow");
  mend();
  expect(await w.ports.ended.admissions(A)).toHaveLength(1);
  await w.graph.reconcile(A);
  expect([on(w, A, B), w.list(A, "barred").has(B)]).toEqual([[], true]);
});

describe("a friendship someone ended with another app, which said so in a notice alone", () => {
  /** What that app does: a notice for the other person, and them off the list. unset's own record stays as it was. */
  async function endedBy(w: World, me: Did, other: Did) {
    const { requestId, peerRequestId } = record(w, me, FRIEND, other) as Record<string, string | undefined>;
    const about = { requestId, ...(peerRequestId === undefined ? {} : { peerRequestId }) };
    const createdAt = "2026-12-02T01:00:00Z";
    const notice = { $type: NOTICE, subject: other, kind: "friend-ended", createdAt, ...about };
    w.spaces.set(`${inboxOf(other)} ${me} ${NOTICE} theirs`, notice);
    w.list(me, "sh.unset.space.friends").delete(other);
  }
  const friendsOf = (w: World, me: Did) => [...w.list(me, "sh.unset.space.friends")];
  const unread = (w: World, owner: Did, writer: Did) =>
    breaks(w.ports.reader, "list", (reader: Did, _space: string, from: Did) => reader === owner && from === writer);

  test.each([
    [A, B],
    [B, A],
  ] as const)("lets nobody back in on the visit of whoever ended it, and is over for both (%#)", async (one, two) => {
    const w = await close();
    await endedBy(w, one, two);
    await w.graph.reconcile(one);
    expect(friendsOf(w, one)).toEqual([]);
    await visits(w);
    expect([friendsOf(w, A), friendsOf(w, B)]).toEqual([[], []]);
    for (const [me, other] of [
      [A, B],
      [B, A],
    ] as const)
      expect(record(w, me, FRIEND, other)).toMatchObject({ state: "ended" });
  });

  test("lets nobody back in where the other person took it in before", async () => {
    const w = await close();
    await endedBy(w, B, A);
    await w.graph.reconcile(A);
    w.spaces.delete(`${inboxOf(A)} ${B} ${NOTICE} theirs`);
    await visits(w);
    expect([friendsOf(w, A), friendsOf(w, B)]).toEqual([[], []]);
  });

  test.each([
    ["the notice", (w: World) => unread(w, A, B)],
    ["the other person's record", (w: World) => breaks(w.ports.own, "get", (did: Did) => did === A)],
  ])("lets nobody back in while %s cannot be read, and a friend after that", async (_what, away) => {
    const w = await close();
    w.list(B, "sh.unset.space.friends").delete(A);
    const back = away(w);
    await w.graph.reconcile(B);
    expect(friendsOf(w, B)).toEqual([]);
    back();
    await w.graph.reconcile(B);
    expect(friendsOf(w, B)).toEqual([A]);
  });

  test("lets nobody back in where the member's own app took them off, and the notice cannot be read yet", async () => {
    const w = await close();
    await endedBy(w, B, A);
    w.list(A, "sh.unset.space.friends").delete(B);
    const back = unread(w, A, B);
    await w.graph.reconcile(A);
    expect(friendsOf(w, A)).toEqual([]);
    back();
    await visits(w);
    expect(record(w, A, FRIEND, B)).toMatchObject({ state: "ended" });
  });

  test.each([
    [A, B],
    [B, A],
  ] as const)("is not taken for the end of the friendship they made after it (%#)", async (me, other) => {
    const w = await close();
    await endedBy(w, me, other);
    await visits(w);
    await w.graph.ask(me, other, "friend");
    await w.graph.answer(other, me, true);
    await visits(w);
    for (const [one, two] of [
      [A, B],
      [B, A],
    ] as const) {
      w.list(one, "sh.unset.space.friends").delete(two);
      await w.graph.reconcile(one);
      expect(friendsOf(w, one)).toEqual([two]);
    }
  });
});

describe("a friendship someone ended with another app by a notice alone, and is still on the list of", () => {
  const FRIENDS = "sh.unset.space.friends";
  const BOTH = [
    [A, B],
    [B, A],
  ] as const;
  const at = "2026-12-02T01:00:00Z";
  const leaves = (w: World, me: Did, other: Did, about: Readonly<Record<string, unknown>>) =>
    w.spaces.set(`${inboxOf(other)} ${me} ${NOTICE} theirs`, {
      $type: NOTICE,
      subject: other,
      kind: "friend-ended",
      createdAt: at,
      ...about,
    });
  const idOf = (w: World, me: Did, other: Did) => (record(w, me, FRIEND, other) as { requestId?: string }).requestId;
  const over = (w: World) => {
    for (const [me, other] of BOTH) {
      expect(w.list(me, FRIENDS).has(other)).toBe(false);
      expect(record(w, me, FRIEND, other)).toMatchObject({ state: "ended" });
    }
  };
  const still = (w: World) => {
    for (const [me, other] of BOTH) {
      expect(w.list(me, FRIENDS).has(other)).toBe(true);
      expect(record(w, me, FRIEND, other)).toMatchObject({ state: "accepted" });
    }
  };

  test.each(BOTH)("goes off both lists by the other's visit and their own (%#)", async (me, other) => {
    const w = await close();
    leaves(w, me, other, { requestId: idOf(w, me, other) });
    await w.graph.reconcile(other);
    // Over for both at once, and the visit that takes the other person off their list is asked for.
    expect(await w.graph.side(me, other, "friend")).toEqual({ ok: true, value: "none" });
    expect(w.pending).toContain(me);
    await w.graph.reconcile(me);
    over(w);
    await visits(w);
    expect(await unfinished(w)).toEqual([]);
    // The other lists are not the friendship's.
    expect(on(w, me, other)).toContain("followers");
  });

  test.each(BOTH)(
    "goes off them where the notice names the other of two requests that crossed (%#)",
    async (me, other) => {
      const w = world();
      await w.graph.ask(A, B, "friend");
      await w.graph.ask(B, A, "friend");
      await w.graph.answer(A, B, true);
      await visits(w);
      still(w);
      const { requestId, peerRequestId } = record(w, other, FRIEND, me) as Record<string, string>;
      leaves(w, me, other, { requestId: peerRequestId ?? requestId, peerRequestId: requestId });
      await visits(w);
      over(w);
    },
  );

  test.each(BOTH)(
    "goes off them where neither record has an id, unless they made theirs since (%#)",
    async (me, other) => {
      for (const since of [false, true]) {
        const w = await close();
        for (const [one, two] of BOTH) {
          const { requestId: _id, ...bare } = record(w, one, FRIEND, two) as Record<string, unknown>;
          w.own.set(`${one} ${FRIEND} ${two}`, bare);
        }
        const made = {
          $type: FRIEND,
          subject: other,
          state: "accepted",
          createdAt: "2026-12-02T02:00:00Z",
        };
        if (since) w.own.set(`${me} ${FRIEND} ${other}`, made);
        leaves(w, me, other, {});
        await visits(w);
        if (since) expect(record(w, me, FRIEND, other)).toEqual(made);
        else over(w);
      }
    },
  );

  test.each([
    ["sign-in is gone", "session_ended"],
    ["server is away", "pds_unreachable"],
  ] as const)("is noted while their %s, and goes off the list after", async (_what, failure) => {
    const w = await close();
    leaves(w, B, A, { requestId: idOf(w, B, A) });
    const back = [
      breaks(w.ports.own, "get", (did: Did) => did === B, failure),
      breaks(w.ports.own, "refuseLate", (did: Did) => did === B, failure),
      breaks(w.ports.members, "remove", (did: Did) => did === B, failure),
    ];
    await visits(w);
    expect([on(w, A, B), on(w, B, A)]).toEqual([
      ["followers", "chosen"],
      ["followers", "friends"],
    ]);
    expect(await unfinished(w)).toEqual(["end_friendship"]);
    for (const mend of back) mend();
    // It needs no second look at the notice.
    w.spaces.delete(`${inboxOf(A)} ${B} ${NOTICE} theirs`);
    await w.graph.reconcile(B);
    await visits(w);
    over(w);
    expect(await unfinished(w)).toEqual([]);
  });

  test("is over for both after a stop at any step between the two sides", async () => {
    for (let stop = 1; ; stop += 1) {
      const w = await close();
      leaves(w, B, A, { requestId: idOf(w, B, A) });
      let step = 0;
      const dies = <P extends object>(port: P) => {
        for (const name of Object.keys(port) as (keyof P)[]) {
          const real = port[name] as (...args: unknown[]) => unknown;
          port[name] = ((...args: unknown[]) => {
            step += 1;
            if (step >= stop) throw new Error("the process stopped");
            return real.apply(port, args);
          }) as P[typeof name];
        }
      };
      const kept = [w.ports.own, w.ports.members, w.ports.ended, w.ports.foreign].map((port) => [port, { ...port }]);
      for (const [port] of kept) dies(port as object);
      await w.graph.reconcile(A).catch(() => undefined);
      await w.graph.reconcile(B).catch(() => undefined);
      for (const [port, real] of kept) Object.assign(port as object, real);
      const done = step < stop;
      await visits(w);
      over(w);
      expect(await unfinished(w)).toEqual([]);
      if (done) break;
    }
  });

  test.each([
    ["names another friendship", { requestId: "another" }],
    ["names none", {}],
    ["is for somebody else", { subject: C }],
  ])("stays there when the notice %s", async (_what, about) => {
    const w = await close();
    const id = "subject" in about ? { requestId: idOf(w, B, A) } : {};
    leaves(w, B, A, { ...id, ...about });
    await visits(w);
    still(w);
    expect(await unfinished(w)).toEqual([]);
  });

  test("stays there when somebody else left the notice", async () => {
    const w = await close();
    w.spaces.set(`${inboxOf(A)} ${C} ${NOTICE} theirs`, {
      $type: NOTICE,
      subject: A,
      kind: "friend-ended",
      createdAt: at,
      requestId: idOf(w, B, A),
    });
    await visits(w);
    still(w);
  });

  test.each(BOTH)("stays there for the friendship made since, whatever the old notice says (%#)", async (me, other) => {
    const w = await close();
    leaves(w, me, other, { requestId: idOf(w, me, other) });
    await visits(w);
    over(w);
    await w.graph.ask(me, other, "friend");
    await w.graph.answer(other, me, true);
    await visits(w);
    still(w);
    expect(await unfinished(w)).toEqual([]);
  });

  test("stays there where their record is of a newer friendship than the one the notice ends", async () => {
    const w = await close();
    leaves(w, B, A, { requestId: idOf(w, B, A) });
    const newer = {
      $type: FRIEND,
      subject: A,
      state: "accepted",
      createdAt: at,
      requestId: "newer",
    };
    w.own.set(`${B} ${FRIEND} ${A}`, newer);
    await w.graph.reconcile(A);
    await w.graph.reconcile(B);
    expect([record(w, B, FRIEND, A), on(w, B, A)]).toEqual([newer, ["followers", "friends"]]);
  });
});

describe("whose inbox holds a friendship notice stays with the member's own records, by the notice's key", () => {
  /** The keys of the notices `me` left for `other`, and of the deliveries that name `other`. */
  const keys = (w: World, me: Did, other: Did) => {
    const [notices, deliveries] = [`${inboxOf(other)} ${me} ${NOTICE} `, `${me} ${DELIVERY} `];
    const after = (start: string) => (key: string) => (key.startsWith(start) ? [key.slice(start.length)] : []);
    const named = [...w.own].filter(([, value]) => (value as { subject?: string }).subject === other);
    return {
      left: [...w.spaces.keys()].flatMap(after(notices)).toSorted(),
      kept: named.flatMap(([key]) => after(deliveries)(key)).toSorted(),
    };
  };

  test.each([
    ["friend-accepted", (w: World) => w.graph.answer(A, B, true)],
    ["friend-declined", (w: World) => w.graph.answer(A, B, false)],
    [
      "friend-ended",
      async (w: World) => {
        await w.graph.answer(A, B, true);
        return w.graph.end(A, B, "friend");
      },
    ],
  ] as const)("%s", async (kind, act) => {
    const w = world();
    await w.graph.ask(B, A, "friend");
    expect(await act(w)).toMatchObject({ ok: true });
    await visits(w);
    const { left, kept } = keys(w, A, B);
    expect(told(w, A, B)).toContain(kind);
    for (const key of left) expect(kept).toContain(key);
    // It has nothing left to do: a visit sends nothing again, and nothing else is kept with it.
    expect(underWay(w.own, A)).toEqual([]);
    for (const key of kept) {
      const value = record(w, A, DELIVERY, key) as object;
      expect(Object.keys(value).toSorted()).toEqual(["$type", "createdAt", "kind", "subject"]);
    }
  });

  test("a yes that was sent, its answer lost, and is taken back", async () => {
    const w = world();
    await w.graph.ask(B, A, "friend");
    const put = w.ports.foreign.put.bind(w.ports.foreign);
    const graph = createGraph({
      ...w.ports,
      foreign: {
        ...w.ports.foreign,
        put: async (...asked) => {
          await put(...asked);
          return { ok: false, failure: "pds_unreachable" };
        },
      },
    });
    await graph.answer(A, B, true);
    await w.graph.end(A, B, "friend");
    await visits(w);
    const { left, kept } = keys(w, A, B);
    expect(left).toHaveLength(2);
    expect(kept).toEqual(left);
  });
});

describe("friends missing from the list whose servers do not answer", () => {
  const some = (count: number) =>
    Array.from("defghijklmnop".slice(0, count), (letter) => `did:plc:${letter.repeat(24)}` as Did);

  /** A's friends, none of them on the list, and those of `away` with a server that never answers. */
  async function without(all: readonly Did[], away: readonly Did[]) {
    const w = world();
    for (const other of all) {
      await w.graph.ask(other, A, "friend");
      await w.graph.answer(A, other, true);
    }
    await w.graph.reconcile(A);
    w.list(A, "sh.unset.space.friends").clear();
    const get = w.ports.own.get.bind(w.ports.own);
    const silent = Promise.withResolvers<never>();
    let looked = 0;
    w.ports.own.get = (did, ...rest) => {
      if (!away.includes(did)) return get(did, ...rest);
      looked += 1;
      return silent.promise;
    };
    return { w, looked: () => looked, friends: () => w.list(A, "sh.unset.space.friends") };
  }

  test("keep neither the other friends nor a removal waiting", async () => {
    const away = some(5);
    const elsewhere = `did:plc:${"z".repeat(24)}` as Did;
    const { w, friends } = await without([...away, C, elsewhere, B], away);
    const { requestId } = record(w, A, FRIEND, elsewhere) as { requestId: string };
    const visit = w.graph.reconcile(A);
    // Long enough for the visit to be waiting for them.
    await Bun.sleep(100);
    // Another app ends one just after it was looked at, and says so in a notice alone.
    const about = {
      subject: A,
      kind: "friend-ended",
      createdAt: "2026-12-02T01:00:00Z",
      requestId,
    };
    w.spaces.set(`${inboxOf(A)} ${elsewhere} ${NOTICE} theirs`, { $type: NOTICE, ...about });
    const since = performance.now();
    expect(await w.graph.end(A, C, "friend")).toMatchObject({ ok: true });
    expect(performance.now() - since).toBeLessThan(1_000);
    await visit;
    expect(performance.now() - since).toBeLessThan(8_000);
    // Those ended meanwhile were looked at before that, and are not let in for it.
    expect([...friends()]).toEqual([B]);
  }, 60_000);

  test("take turns: a visit asks a few, and the next one goes on with the others", async () => {
    const away = some(13);
    const { w, looked, friends } = await without([...away, B], away);
    let place: string | undefined;
    const asked: number[] = [];
    for (let visits = 0; visits < 2; visits += 1) {
      const before = looked();
      const visit = await w.graph.reconcile(A, place);
      place = "place" in visit ? visit.place : undefined;
      asked.push(looked() - before);
    }
    expect(Math.max(...asked)).toBeLessThanOrEqual(10);
    expect(asked.reduce((sum, each) => sum + each)).toBe(away.length);
    expect([...friends()]).toEqual([B]);
  }, 60_000);
});
