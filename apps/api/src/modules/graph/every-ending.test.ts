// An ending in which one step fails: whoever loses access is taken off every list that can still be reached, the ending
// is not finished until all of it is done, and what a failed read did not say is not taken for a no.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createGraph } from "./graph.ts";
import { A, B, C, inboxOf, underWay, world } from "./test-world.ts";
import { ANSWER, BLOCK, DELIVERY, FOLLOW, FRIEND, NOTICE, type Failure } from "./types.ts";

type World = ReturnType<typeof world>;
type Lists = World["ports"]["members"];
const LISTS = ["followers", "friends", "chosen"] as const;
const WAITING = { ok: true, value: { waiting: true } } as const;
const FINISHED = { ok: true, value: { waiting: false } } as const;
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
    w.own.set(`${A} ${BLOCK} ${B}`, { $type: BLOCK, subject: B, createdAt: "2026-12-02T01:00:00Z" });
    const mend = breaks(w.ports.members, "remove", listOf(A, type), failure);
    expect(await w.graph.reconcile(A)).toMatchObject({ ok: false });
    expect([on(w, A, B), w.list(A, "barred").has(B)]).toEqual([[type], true]);
    mend();
    await visits(w);
    expect(on(w, A, B)).toEqual([]);
  });

  test("a block takes the person off every list when the inbox takes no one more", async () => {
    const w = await close();
    breaks(w.ports.members, "bar", () => true, failure);
    expect(await w.graph.block(A, B)).toEqual(WAITING);
    expect([on(w, A, B), on(w, B, A)]).toEqual([[], ["friends"]]);
  });

  test("a visit takes someone another app blocked off the lists when the inbox cannot be reached", async () => {
    const w = await close();
    w.own.set(`${A} ${BLOCK} ${B}`, { $type: BLOCK, subject: B, createdAt: "2026-12-02T01:00:00Z" });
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
    expect(record(w, A, ANSWER, `friend:${B}`)).toMatchObject({ answer: "approved", requestId: "crossed" });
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
  const add = w.ports.members.add.bind(w.ports.members) as Lists["add"];
  w.ports.members.add = async (did, type, dids) => {
    const added = await add(did, type, dids);
    // Another app blocks them just after the follow was let in.
    w.own.set(`${A} ${BLOCK} ${B}`, { $type: BLOCK, subject: B, createdAt: "2026-12-02T01:00:00Z" });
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
    expect(kept).toEqual(expect.arrayContaining(left));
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
    const put = w.ports.foreign.put;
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
