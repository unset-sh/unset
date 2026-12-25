// The requests and answers other apps read as well: two members become friends and stop being it through them, each with
// their own grant, next to the records before them, which members who have not agreed to the new ones still write.
import { describe, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import type { Did } from "../../shared/identity/index.ts";
import { field } from "./types.ts";
import { createGraph } from "./graph.ts";
import { createHandshake } from "./handshake.ts";
import { A, B, C, inboxOf, world as anyWorld } from "./test-world.ts";

const world = () => anyWorld(true, true);
type World = ReturnType<typeof world>;
const REQUEST = "sh.unset.friendship.request";
const RESPONSE = "sh.unset.friendship.response";
const OLD_REQUEST = "sh.unset.graph.friendRequest";
const OLD_NOTICE = "sh.unset.graph.notice";
const FRIENDS = "sh.unset.space.friends";

/** What `from` left in `to`'s inbox, by record key. */
const left = ({ spaces }: World, from: Did, to: Did, collection: string): Record<string, unknown> => {
  const at = `${inboxOf(to)} ${from} ${collection} `;
  return Object.fromEntries(
    [...spaces].filter(([key]) => key.startsWith(at)).map(([key, value]) => [key.slice(at.length), value]),
  );
};
const lose = (w: World, from: Did, to: Did, collection: string) => {
  const keys = Object.keys(left(w, from, to, collection));
  expect(keys).not.toEqual([]);
  for (const key of keys) w.spaces.delete(`${inboxOf(to)} ${from} ${collection} ${key}`);
};
const visit = async (w: World, ...who: Did[]) => {
  for (const did of who) expect(await w.graph.reconcile(did)).toMatchObject({ ok: true });
};
const state = async ({ graph, list }: World, me: Did, other: Did) => {
  const side = await graph.side(me, other, "friend");
  return `${side.ok ? side.value : side.failure}${list(me, FRIENDS).has(other) ? ", listed" : ""}`;
};
const states = async (w: World) => [await state(w, A, B), await state(w, B, A)];
const FRIENDLY = ["accepted, listed", "accepted, listed"];
const APART = ["none", "none"];
const asks = async (w: World, me: Did, other: Did) =>
  expect(await w.graph.ask(me, other, "friend")).toMatchObject({ ok: true, value: { state: "pending" } });
/** A asked and B accepted; A has not read it yet. */
const accepted = async (w: World) => {
  await asks(w, A, B);
  expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: true });
};
const befriend = async (w: World) => {
  await accepted(w);
  await visit(w, A);
  expect(await states(w)).toEqual(FRIENDLY);
};
const requests = async ({ graph }: World, me: Did) => {
  const inbox = await graph.inbox(me);
  return inbox.ok ? inbox.value.requests.map(({ did }) => did) : inbox.failure;
};
/** Nothing of `other`'s own records can be read: only what they left in the inbox. */
const onlyTheInbox = ({ localMembers, gone }: World, other: Did) => {
  localMembers.delete(other);
  gone.add(other);
};

describe("asking and accepting", () => {
  test("the request and its acceptance are records of their own, one naming the other's address and version", async () => {
    const w = world();
    await befriend(w);
    const [[id, request]] = Object.entries(left(w, A, B, REQUEST)) as [[string, object]];
    expect(request).toEqual({ $type: REQUEST, createdAt: expect.any(String) as string });
    expect(left(w, B, A, RESPONSE)).toEqual({
      [id]: {
        $type: RESPONSE,
        request: { uri: `${inboxOf(B)}/${A}/${REQUEST}/${id}`, cid: await recordCid(request) },
        status: "accepted",
        createdAt: expect.any(String) as string,
      },
    });
    expect([left(w, A, B, OLD_REQUEST), left(w, B, A, OLD_NOTICE)]).toEqual([{}, {}]);
  });

  test("the acceptance lets nobody in while the asker's own withdrawal could lie unread in the other inbox", async () => {
    const w = world();
    await accepted(w);
    onlyTheInbox(w, B);
    // It waits and has not failed: it is looked at again within the hour.
    expect(await w.graph.reconcile(A)).toMatchObject({ ok: true, value: "unread" });
    expect(await state(w, A, B)).toBe("pending");
    w.gone.delete(B);
    await visit(w, A);
    expect(await state(w, A, B)).toBe("accepted, listed");
  });

  test("an acceptance that was lost is left again by whoever gave it, with their grant alone", async () => {
    const w = world();
    await accepted(w);
    lose(w, B, A, RESPONSE);
    w.gone.add(A);
    await visit(w, B);
    w.gone.delete(A);
    // Their own record of it cannot be read: the response is all there is.
    const get = w.ports.own.get.bind(w.ports.own);
    (w.ports.own as { get: typeof get }).get = (did, collection, rkey) =>
      did === B && collection === "sh.unset.graph.friend"
        ? Promise.resolve({ ok: false, failure: "pds_unreachable" })
        : get(did, collection, rkey);
    await visit(w, A);
    expect(await state(w, A, B)).toBe("accepted, listed");
  });

  test("a request that is sent again stays as it was", async () => {
    const w = world();
    await asks(w, A, B);
    const sent = left(w, A, B, REQUEST);
    await visit(w, A, A);
    await asks(w, A, B);
    expect(left(w, A, B, REQUEST)).toEqual(sent);
  });

  test.each([
    ["the one accepts first", [A, B]],
    ["the other accepts first", [B, A]],
  ] as const)(
    "two requests that crossed make one friendship, which either ends: %s",
    async (_name, [first, second]) => {
      for (const ender of [A, B]) {
        const w = world();
        await asks(w, A, B);
        await asks(w, B, A);
        expect(await w.graph.answer(first, second, true)).toMatchObject({ ok: true });
        await visit(w, second, first, second);
        expect(await states(w)).toEqual(FRIENDLY);
        expect(await w.graph.end(ender, ender === A ? B : A, "friend")).toMatchObject({ ok: true });
        await visit(w, A, B, A, B);
        expect(await states(w)).toEqual(APART);
        expect([await requests(w, A), await requests(w, B)]).toEqual([[], []]);
      }
    },
  );

  test("a crossed request that cannot be read holds the acceptance up, and no wrong friendship is noted", async () => {
    const w = world();
    await accepted(w);
    const list = w.ports.reader.list.bind(w.ports.reader);
    let asked = 0;
    const away = { ok: false, reason: "unavailable" } as const;
    // The visit's own read of it goes through; the one for the acceptance does not.
    (w.ports.reader as { list: typeof list }).list = (viewer, space, repo, collection, share) =>
      collection === REQUEST && ++asked > 1 ? Promise.resolve(away) : list(viewer, space, repo, collection, share);
    onlyTheInbox(w, B);
    await w.graph.reconcile(A);
    expect(asked).toBeGreaterThan(1);
    expect(await state(w, A, B)).toBe("pending");
    asked = Number.NEGATIVE_INFINITY;
    w.gone.delete(B);
    await visit(w, A);
    expect(await state(w, A, B)).toBe("accepted, listed");
  });
});

describe("accepting where a response lies in the place of theirs already", () => {
  /** The version of some other record. */
  const OTHER_CID = "bafyreiclp443lavogvhj3d2ob2cxbfuscni2k5jk7bebjzg7khl3esabwq";
  /** A asked B; B's repo has `said` where the response to it goes, as another app or an earlier try left it. */
  const answeredBefore = async (w: World, said: (request: { uri: string; cid: string }) => object) => {
    await asks(w, A, B);
    const [[id = "", request] = []] = Object.entries(left(w, A, B, REQUEST));
    const ref = { uri: `${inboxOf(B)}/${A}/${REQUEST}/${id}`, cid: await recordCid(request) };
    const record = { $type: RESPONSE, request: ref, createdAt: "2026-12-01T00:00:00Z", ...said(ref) };
    w.spaces.set(`${inboxOf(A)} ${B} ${RESPONSE} ${id}`, record);
    return { id, record };
  };

  test.each([
    ["a no to this request", () => ({ status: "declined" })],
    [
      "a yes to another version of it",
      ({ uri }: { uri: string }) => ({ status: "accepted", request: { uri, cid: OTHER_CID } }),
    ],
    [
      "a yes to another request under the same key",
      ({ uri, cid }: { uri: string; cid: string }) => ({
        status: "accepted",
        request: { uri: uri.replace(`/self/${A}/`, `/self/${C}/`), cid },
      }),
    ],
  ])("%s lets nobody in, and is not written over", async (_name, said) => {
    const w = world();
    const { id, record } = await answeredBefore(w, said);
    expect(await w.graph.answer(B, A, true)).toEqual({ ok: false, failure: "failed" });
    await visit(w, B, B);
    expect(await state(w, B, A)).toBe("none");
    expect(left(w, B, A, RESPONSE)).toEqual({ [id]: record });
    expect(await requests(w, B)).toEqual([]);
    // Asked anew, it can be answered.
    await visit(w, A);
    if ((await state(w, A, B)) === "pending") expect(await w.graph.end(A, B, "friend")).toMatchObject({ ok: true });
    await befriend(w);
  });

  test("the same yes, whose answer was lost, makes them friends", async () => {
    const w = world();
    await answeredBefore(w, () => ({ status: "accepted" }));
    expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: true });
    await visit(w, A);
    expect(await states(w)).toEqual(FRIENDLY);
  });

  test("one that cannot be read lets nobody in until it can", async () => {
    const w = world();
    await answeredBefore(w, () => ({ status: "accepted" }));
    const { reader } = w.ports;
    const read: typeof reader.read = (...asked) => earlier.read(...asked);
    const earlier = { ...reader };
    const away = { ok: false as const, reason: "unavailable" as const };
    const reading: typeof read = async (...asked) => (asked[3] === RESPONSE ? away : read(...asked));
    Object.assign(w.ports.reader, { read: reading });
    expect(await w.graph.answer(B, A, true)).toEqual({ ok: false, failure: "pds_unreachable" });
    await w.graph.reconcile(B);
    expect(w.list(B, FRIENDS).has(A)).toBe(false);
    Object.assign(w.ports.reader, { read });
    await visit(w, B, A);
    expect(await states(w)).toEqual(FRIENDLY);
  });

  test("a yes that was said before the friendship was noted is taken back with it, where both had asked", async () => {
    const w = world();
    await asks(w, A, B);
    await asks(w, B, A);
    const earlier = { ...w.ports.own };
    const put: typeof earlier.put = (...asked) => earlier.put(...asked);
    const failing: typeof put = (did, collection, rkey, record) =>
      field(record, "state") === "accepted"
        ? Promise.resolve({ ok: false, failure: "failed" })
        : put(did, collection, rkey, record);
    Object.assign(w.ports.own, { put: failing });
    expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: false });
    expect(Object.values(left(w, B, A, RESPONSE))).toMatchObject([{ status: "accepted" }]);
    Object.assign(w.ports.own, { put });
    expect(await w.graph.end(B, A, "friend")).toMatchObject({ ok: true });
    // The acceptance that had begun finds the no in its place, once, and is dropped.
    for (const did of [A, B]) await w.graph.reconcile(did);
    await visit(w, A, B);
    expect(await states(w)).toEqual(APART);
    const said = Object.values(left(w, B, A, RESPONSE));
    expect(said.map((each) => field(each, "status"))).not.toContain("accepted");
  });

  test("nobody is let in by a yes the data server did not take", async () => {
    const w = world();
    await asks(w, A, B);
    const [id = ""] = Object.keys(left(w, A, B, REQUEST));
    w.refused.add(id);
    expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: false });
    expect(w.list(B, FRIENDS).has(A)).toBe(false);
    w.refused.delete(id);
    await visit(w, B, A);
    expect(await states(w)).toEqual(FRIENDLY);
  });
});

describe("saying no, and ending", () => {
  test("a refusal takes the request off the asker's side, unseen, and they may ask anew", async () => {
    const w = world();
    await asks(w, A, B);
    const [first] = Object.keys(left(w, A, B, REQUEST));
    expect(await w.graph.answer(B, A, false)).toMatchObject({ ok: true });
    expect(Object.values(left(w, B, A, RESPONSE))).toMatchObject([{ status: "declined" }]);
    const inbox = await w.graph.inbox(A);
    expect(inbox.ok && inbox.value.notices).toEqual([]);
    expect(await states(w)).toEqual(APART);
    await asks(w, A, B);
    const again = Object.keys(left(w, A, B, REQUEST));
    expect(again).toHaveLength(1);
    expect(again).not.toEqual([first]);
    expect(await requests(w, B)).toEqual([A]);
  });

  test("a withdrawn request is over also where it still lies in the inbox", async () => {
    const w = world();
    await asks(w, A, B);
    const lying = [...w.spaces].filter(([key]) => key.includes(REQUEST));
    expect(await w.graph.end(A, B, "friend")).toMatchObject({ ok: true });
    expect(left(w, A, B, REQUEST)).toEqual({});
    for (const [key, value] of lying) w.spaces.set(key, value);
    expect(await requests(w, B)).toEqual([]);
    expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: false });
    expect(await states(w)).toEqual(APART);
  });

  test("a request is not shown while the responses beside it, which may withdraw it, cannot be read", async () => {
    const w = world();
    await asks(w, A, B);
    const lying = [...w.spaces].filter(([key]) => key.includes(REQUEST));
    await w.graph.end(A, B, "friend");
    for (const [key, value] of lying) w.spaces.set(key, value);
    const list = w.ports.reader.list.bind(w.ports.reader);
    (w.ports.reader as { list: typeof list }).list = (...args) =>
      args[3] === RESPONSE ? Promise.resolve({ ok: false, reason: "unavailable" }) : list(...args);
    expect(await requests(w, B)).toEqual([]);
  });

  test("an acceptance that is sent late leaves the no that came before it", async () => {
    const w = world();
    const handshake = createHandshake(w.ports);
    const at = "2026-12-02T00:00:00Z";
    const request = {
      uri: `${inboxOf(B)}/${A}/${REQUEST}/one`,
      cid: await recordCid({ $type: REQUEST, createdAt: at }),
    };
    expect(await handshake.decline(B, A, [request], at)).toMatchObject({ ok: true });
    expect(await handshake.accept(B, A, request, at)).toMatchObject({ ok: true });
    expect(left(w, B, A, RESPONSE)).toMatchObject({ one: { status: "declined" } });
  });

  test.each([
    ["the asker", A, B],
    ["the one asked", B, A],
  ] as const)("%s ends it with their own grant alone, and no later visit brings it back", async (_name, me, other) => {
    const w = world();
    await befriend(w);
    w.gone.add(other);
    w.localMembers.delete(other);
    expect(await w.graph.end(me, other, "friend")).toMatchObject({ ok: true });
    w.gone.delete(other);
    onlyTheInbox(w, me);
    await visit(w, other, other);
    expect(await state(w, other, me)).toBe("none");
    w.gone.delete(me);
    await visit(w, me, other, me, other);
    expect(await states(w)).toEqual(APART);
    const said = { ...left(w, B, A, RESPONSE), ...left(w, A, B, RESPONSE) };
    expect(Object.values(said).some((each) => field(each, "status") === "declined")).toBe(true);
  });

  describe("a no that counts is read, however many newer ones about other requests lie beside it", () => {
    /** Newer refusals by `from` of requests that `to` made and are long over. */
    const more = async (w: World, from: Did, to: Did) => {
      for (let n = 0; n < 12; n += 1) {
        const createdAt = `2026-12-03T00:00:${String(n).padStart(2, "0")}Z`;
        const request = {
          uri: `${inboxOf(from)}/${to}/${REQUEST}/old${n}`,
          cid: await recordCid({ $type: REQUEST, createdAt }),
        };
        const response = { $type: RESPONSE, request, status: "declined", createdAt };
        w.spaces.set(`${inboxOf(to)} ${from} ${RESPONSE} old${n}`, response);
      }
    };
    /** `me` ends the friendship with another app: all there is of it is what they leave in the inbox. */
    const says = async (w: World, me: Did, other: Did, collection: string) => {
      const [[id = "", sent]] = Object.entries(left(w, A, B, REQUEST)) as [[string, unknown]];
      const request = { uri: `${inboxOf(B)}/${A}/${REQUEST}/${id}`, cid: await recordCid(sent) };
      const createdAt = "2026-12-02T12:00:00Z";
      const record =
        collection === RESPONSE
          ? { $type: RESPONSE, request, status: "declined", createdAt }
          : { $type: OLD_NOTICE, subject: other, kind: "friend-ended", requestId: id, createdAt };
      w.spaces.set(`${inboxOf(other)} ${me} ${collection} ${id}`, record);
    };
    const reads = [
      ["on a visit", (w: World, me: Did) => visit(w, me)],
      ["as the member looks at that person", (w: World, me: Did, other: Did) => w.graph.sync(me, other)],
    ] as const;
    for (const [how, read] of reads)
      test.each([
        ["the one asked", B, A, RESPONSE],
        ["the asker", A, B, RESPONSE],
        ["the one asked, in the record before these", B, A, OLD_NOTICE],
      ] as const)(`${how}, by %s`, async (_name, me, other, collection) => {
        const w = world();
        await befriend(w);
        await says(w, me, other, collection);
        await more(w, me, other);
        onlyTheInbox(w, me);
        await read(w, other, me);
        expect(await state(w, other, me)).toBe("none");
      });

    test("also while their acceptance has begun and is not in their own record yet", async () => {
      const w = world();
      await asks(w, A, B);
      const [id = ""] = Object.keys(left(w, A, B, REQUEST));
      const delivery = "sh.unset.graph.delivery";
      const job = { $type: delivery, subject: A, kind: "friend-accepted", requestId: id, createdAt: w.ports.now() };
      w.own.set(`${B} ${delivery} begun`, job);
      await w.graph.end(A, B, "friend");
      await more(w, A, B);
      await w.graph.sync(B, A);
      expect(w.own.get(`${B} sh.unset.graph.friend ${A}`)).toMatchObject({ state: "ended", requestId: id });
    });
  });

  test("a request or response that is only missing ends nothing", async () => {
    const w = world();
    await befriend(w);
    lose(w, A, B, REQUEST);
    lose(w, B, A, RESPONSE);
    await visit(w, A, B, A, B);
    expect(await states(w)).toEqual(FRIENDLY);
  });

  test("lifting a block shows no request from before, by its own key also when its clock was ahead", async () => {
    const w = world();
    const now = w.ports.now;
    (w.ports as { now: () => string }).now = () => "2027-01-01T00:00:00Z";
    await asks(w, A, B);
    (w.ports as { now: () => string }).now = now;
    expect(await w.graph.block(B, A)).toMatchObject({ ok: true });
    expect(await w.graph.unblock(B, A)).toMatchObject({ ok: true });
    await visit(w, A, B, A, B);
    expect(await requests(w, B)).toEqual([]);
    await w.graph.end(A, B, "friend");
    await asks(w, A, B);
    expect(await requests(w, B)).toEqual([A]);
  });
});

// Deleting everything unset saved finds the inboxes by these records alone (libs/atproto/pds/space-repo.ts `clearInboxes`).
test("whoever left something in an inbox has a record of their own that names that person, whatever became of it", async () => {
  const named = (w: World, me: Did, other: Did) =>
    [...w.own].some(
      ([at, value]) =>
        at.startsWith(`${me} sh.unset.graph.`) && (at.endsWith(`${other}`) || field(value, "subject") === other),
    );
  const stories: readonly (readonly [string, (w: World) => Promise<unknown>])[] = [
    ["asked", (w) => asks(w, A, B)],
    ["withdrawn", async (w) => (await asks(w, A, B), w.graph.end(A, B, "friend"))],
    ["declined", async (w) => (await asks(w, A, B), w.graph.answer(B, A, false))],
    ["declined and asked again", async (w) => (await asks(w, A, B), await w.graph.answer(B, A, false), asks(w, A, B))],
    ["friends", befriend],
    ["ended by the asker", async (w) => (await befriend(w), w.graph.end(A, B, "friend"))],
    ["ended by the one asked", async (w) => (await befriend(w), w.graph.end(B, A, "friend"))],
    ["blocked and lifted", async (w) => (await befriend(w), await w.graph.block(A, B), w.graph.unblock(A, B))],
    ["crossed", async (w) => (await asks(w, A, B), await asks(w, B, A), w.graph.answer(A, B, true))],
  ];
  let checked = 0;
  for (const [name, run] of stories) {
    const w = world();
    await run(w);
    for (const later of [false, true]) {
      if (later) await visit(w, A, B, A, B);
      for (const [me, other] of [
        [A, B],
        [B, A],
      ] as const) {
        if (![...w.spaces.keys()].some((at) => at.startsWith(`${inboxOf(other)} ${me} `))) continue;
        checked += 1;
        expect(`${name}: ${named(w, me, other)}`).toBe(`${name}: true`);
      }
    }
  }
  expect(checked).toBeGreaterThan(20);
});

describe("a no one of them wrote with another app, once they were friends", () => {
  const either = [
    ["the one asked", B, A],
    ["the asker", A, B],
  ] as const;
  /** `me` writes a no with another app: over their response, or where one would lie, and nothing else of theirs moves. */
  const refuseElsewhere = async (w: World, me: Did, other: Did) => {
    const [asker, asked] = [A, B];
    const [id = "", request] = w.sent ?? [];
    const uri = `${inboxOf(asked)}/${asker}/${REQUEST}/${id}`;
    const said = { status: "declined", createdAt: "2026-12-03T00:00:00Z" };
    w.spaces.set(`${inboxOf(other)} ${me} ${RESPONSE} ${id}`, {
      $type: RESPONSE,
      request: { uri, cid: await recordCid(request) },
      ...said,
    });
  };
  type World = ReturnType<typeof world> & { sent?: [string, unknown] };
  const noting = (w: World) => {
    const [sent] = Object.entries(left(w, A, B, REQUEST));
    if (sent !== undefined) w.sent = sent;
  };
  const friends = async (): Promise<World> => {
    const w: World = world();
    await befriend(w);
    noting(w);
    return w;
  };

  test.each(either)("%s: the other person's visit closes it for both at once", async (_name, me, other) => {
    const w = await friends();
    await refuseElsewhere(w, me, other);
    await visit(w, other);
    // The list of whoever said no is still to follow, on their own visit, which was asked for.
    expect((await states(w)).map((each) => each.split(",")[0])).toEqual(APART);
    expect(w.pending).toContain(me);
    w.gone.add(other);
    await visit(w, me);
    w.gone.delete(other);
    expect(await states(w)).toEqual(APART);
    await visit(w, A, B, A, B);
    expect(await states(w)).toEqual(APART);
    await befriend(w);
  });

  test.each(either)("%s: so does the other person opening their profile", async (_name, me, other) => {
    const w = await friends();
    await refuseElsewhere(w, me, other);
    expect(await w.graph.sync(other, me)).toMatchObject({ ok: true });
    await visit(w, me);
    expect(await states(w)).toEqual(APART);
  });

  // The limit docs/decisions/0034 names: nobody else may read what lies in an inbox.
  test.each(either)("%s: it is not seen before the other person is signed in again", async (_name, me, other) => {
    const w = await friends();
    await refuseElsewhere(w, me, other);
    w.gone.add(other);
    await visit(w, me, me);
    expect(await state(w, me, other)).toBe("accepted, listed");
    w.gone.delete(other);
    await visit(w, other, me);
    expect(await states(w)).toEqual(APART);
  });

  test.each(either)("%s: taken off the list as well, nobody is put back on it", async (_name, me, other) => {
    const w = await friends();
    await refuseElsewhere(w, me, other);
    w.list(me, FRIENDS).delete(other);
    w.gone.add(other);
    await visit(w, me);
    expect(w.list(me, FRIENDS).has(other)).toBe(false);
    w.gone.delete(other);
    await visit(w, me);
    expect(await state(w, me, other)).toBe("none");
  });

  test("a friend who is only missing from the list is put back, also where the response was lost", async () => {
    const w = await friends();
    w.list(B, FRIENDS).delete(A);
    await visit(w, B);
    expect(await states(w)).toEqual(FRIENDLY);
    lose(w, B, A, RESPONSE);
    w.list(B, FRIENDS).delete(A);
    await visit(w, B);
    expect(await states(w)).toEqual(FRIENDLY);
  });

  test("a yes that was noted, and whose list could not be written, lets nobody in after it", async () => {
    const w: World = world();
    await asks(w, A, B);
    noting(w);
    const lists = { ...w.ports.members };
    const add: typeof lists.add = (...asked) => lists.add(...asked);
    Object.assign(w.ports.members, { add: () => Promise.resolve({ ok: false, failure: "failed" }) });
    expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: false });
    const list = w.list(B, FRIENDS);
    const seen: boolean[] = [];
    const watched: typeof add = (did, type, dids) => {
      seen.push(did === B && type === FRIENDS);
      return add(did, type, dids);
    };
    Object.assign(w.ports.members, { add: watched });
    await refuseElsewhere(w, B, A);
    await w.graph.reconcile(B);
    expect(await state(w, B, A)).toBe("none");
    await visit(w, B, A, B);
    expect(seen).not.toContain(true);
    expect(list.has(A)).toBe(false);
    expect(await states(w)).toEqual(APART);
  });

  test("an acceptance of a request that was withdrawn with another app lets nobody in", async () => {
    const w: World = world();
    await accepted(w);
    noting(w);
    await refuseElsewhere(w, A, B);
    await visit(w, A);
    expect(await state(w, A, B)).toBe("none");
    await visit(w, B, A);
    expect(await states(w)).toEqual(APART);
  });

  describe("their own record still says yes while the asker waits", () => {
    /** B accepted, and said no with another app before A read anything. */
    const stale = async (): Promise<World> => {
      const w: World = world();
      await accepted(w);
      noting(w);
      await refuseElsewhere(w, B, A);
      return w;
    };
    const away = { ok: false as const, reason: "unavailable" as const };
    /** A's look through the inbox misses what B left; `single`: one record of it cannot be read either. */
    const missing = (w: World, single: boolean) => {
      const { reader } = w.ports;
      const real = { ...reader };
      const list: typeof reader.list = (...asked) =>
        asked[0] === A && asked[2] === B ? Promise.resolve(away) : real.list(...asked);
      const read: typeof reader.read = (...asked) =>
        single && asked[0] === A && asked[2] === B ? Promise.resolve(away) : real.read(...asked);
      Object.assign(reader, { list, read });
      return () => Object.assign(reader, real);
    };

    test("a visit that missed the no in the inbox reads it before it lets them in", async () => {
      const w = await stale();
      missing(w, false);
      await visit(w, A);
      expect(await state(w, A, B)).toBe("none");
      await visit(w, B);
      expect(await states(w)).toEqual(APART);
    });

    test("also where both had asked, and the friendship has the other request's id", async () => {
      const w: World = world();
      await asks(w, B, A);
      await asks(w, A, B);
      noting(w);
      expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: true });
      await refuseElsewhere(w, B, A);
      missing(w, false);
      await visit(w, A);
      expect(await state(w, A, B)).toBe("none");
      await visit(w, B);
      expect(await states(w)).toEqual(APART);
    });

    test("and lets nobody in while it cannot be read", async () => {
      const w = await stale();
      const back = missing(w, true);
      await visit(w, A);
      expect(await state(w, A, B)).toBe("pending");
      back();
      await visit(w, A, B);
      expect(await states(w)).toEqual(APART);
    });

    test("a yes only their own record tells of waits, and is looked at again, while their inbox cannot be read", async () => {
      const w = world();
      await accepted(w);
      lose(w, B, A, RESPONSE);
      const { reader } = w.ports;
      const real = { ...reader };
      Object.assign(reader, {
        read: (...asked: Parameters<typeof reader.read>) =>
          asked[0] === B ? Promise.resolve(away) : real.read(...asked),
      });
      expect(await w.graph.reconcile(A)).toMatchObject({ ok: true, value: "unread" });
      expect(await state(w, A, B)).toBe("pending");
      Object.assign(reader, real);
      await visit(w, A);
      expect(await state(w, A, B)).toBe("accepted, listed");
    });

    test("asking once more reads it as well, and is a new request", async () => {
      const w = await stale();
      await asks(w, A, B);
      expect(await state(w, A, B)).toBe("pending");
      expect(Object.keys(left(w, A, B, REQUEST))).not.toContain(w.sent?.[0]);
      await visit(w, B);
      expect(await state(w, B, A)).toBe("none");
      expect(await requests(w, B)).toEqual([A]);
    });

    test("a no that comes between reading the yes and using it counts", async () => {
      const w: World = world();
      await accepted(w);
      noting(w);
      const { reader } = w.ports;
      const real = { ...reader };
      let once = false;
      const list: typeof reader.list = async (...asked) => {
        const read = await real.list(...asked);
        if (!once && asked[0] === A && asked[3] === RESPONSE) {
          once = true;
          await refuseElsewhere(w, B, A);
        }
        return read;
      };
      Object.assign(reader, { list });
      await visit(w, A);
      expect(once).toBe(true);
      expect(await state(w, A, B)).toBe("none");
    });
  });

  test("a yes begun before the request was withdrawn lets nobody in when it is finished later", async () => {
    const w: World = world();
    await asks(w, A, B);
    noting(w);
    w.refused.add(w.sent?.[0] ?? "");
    expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: false });
    w.refused.clear();
    await refuseElsewhere(w, A, B);
    await w.graph.reconcile(B);
    expect(left(w, B, A, RESPONSE)).toEqual({});
    await visit(w, B, A, B);
    // Their own side still shows a request that waits: it lets nobody in, and nobody is asked.
    expect(await states(w)).toEqual(["pending", "none"]);
    expect(await requests(w, B)).toEqual([]);
  });
});

describe("a member who has not agreed to these records yet", () => {
  const nothingOld = (w: World) =>
    expect([
      left(w, A, B, OLD_REQUEST),
      left(w, B, A, OLD_REQUEST),
      left(w, A, B, OLD_NOTICE),
      left(w, B, A, OLD_NOTICE),
    ]).toEqual([{}, {}, {}, {}]);

  test("is asked to sign in again to ask someone, and the request goes out once they did", async () => {
    const w = world();
    w.earlier.add(A);
    expect(await w.graph.ask(A, B, "friend")).toEqual({ ok: false, failure: "scope_missing" });
    // It waits and has not failed, so the visit does the rest of its work and looks again within the hour.
    expect(await w.graph.reconcile(A)).toMatchObject({ ok: true, value: "unread" });
    expect(await requests(w, B)).toEqual([]);
    nothingOld(w);
    w.earlier.clear();
    await visit(w, A);
    expect(await requests(w, B)).toEqual([A]);
  });

  test.each(["active", "inactive"])(
    "has what ended said while a yes waits for that, their account %s",
    async (account) => {
      // Friends by the records before these: ending that needs no permission for the new ones.
      const w = world();
      const old = createGraph({ ...w.ports, portable: false });
      expect(await old.ask(C, B, "friend")).toMatchObject({ ok: true });
      expect(await old.answer(B, C, true)).toMatchObject({ ok: true });
      await old.reconcile(C);
      w.earlier.add(B);
      await asks(w, A, B);
      expect(await w.graph.answer(B, A, true)).toEqual({ ok: false, failure: "scope_missing" });
      const away = () => Promise.resolve({ ok: false as const, failure: "pds_unreachable" as const });
      await createGraph({ ...w.ports, foreign: { ...w.ports.foreign, put: away } }).end(B, C, "friend");
      const ends = () =>
        Object.values(left(w, B, C, OLD_NOTICE)).filter((notice) => field(notice, "kind") === "friend-ended");
      expect(ends()).toEqual([]);
      if (account === "inactive") w.inactive.add(B);
      await visit(w, B);
      expect(ends()).toHaveLength(1);
      expect(left(w, B, A, RESPONSE)).toEqual({});
      // Signing in again gives the yes only for someone whose account is active.
      w.earlier.clear();
      await visit(w, B, B);
      expect(Object.keys(left(w, B, A, RESPONSE))).toHaveLength(account === "active" ? 1 : 0);
      w.inactive.clear();
      await visit(w, B, A);
      expect(await states(w)).toEqual(FRIENDLY);
    },
  );

  test("is asked to sign in again to accept, lets nobody in before, and is friends once they did", async () => {
    const w = world();
    w.earlier.add(B);
    await asks(w, A, B);
    await asks(w, C, B);
    expect(await w.graph.answer(B, A, true)).toEqual({ ok: false, failure: "scope_missing" });
    expect(await w.graph.reconcile(B)).toMatchObject({ ok: true, value: "unread" });
    await visit(w, A);
    expect(await states(w)).toEqual(["pending", "none"]);
    expect(await requests(w, B)).toEqual([C]);
    nothingOld(w);
    w.earlier.clear();
    await visit(w, B, A);
    expect(await states(w)).toEqual(FRIENDLY);
  });

  test("still ends a friendship at once, for both", async () => {
    for (const [me, other] of [
      [A, B],
      [B, A],
    ] as const) {
      const w = world();
      await befriend(w);
      w.earlier.add(me);
      expect(await w.graph.end(me, other, "friend")).toMatchObject({ ok: true });
      await visit(w, other, me);
      expect(await states(w)).toEqual(APART);
      nothingOld(w);
      w.earlier.clear();
      await visit(w, me);
      expect(Object.values(left(w, me, other, RESPONSE))).toMatchObject([{ status: "declined" }]);
    }
  });
});

describe("next to the records before them", () => {
  /** Two people who used unset before these records, with `done` between them then; both have agreed to them since. */
  const since = async (done: (w: World) => Promise<void>): Promise<World> => {
    const w = anyWorld(true, false);
    await done(w);
    return { ...w, graph: createGraph({ ...w.ports, portable: true }) };
  };
  const before = () => since(befriend);

  test("a request from before is accepted, and either ends the friendship", async () => {
    for (const [ender, other] of [
      [A, B],
      [B, A],
    ] as const) {
      const w = await since((old) => asks(old, A, B));
      expect(Object.keys(left(w, A, B, OLD_REQUEST))).toHaveLength(1);
      expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: true });
      await visit(w, A);
      expect(await states(w)).toEqual(FRIENDLY);
      expect(await w.graph.end(ender, other, "friend")).toMatchObject({ ok: true });
      await visit(w, A, B, A, B);
      expect(await states(w)).toEqual(APART);
      expect([await requests(w, A), await requests(w, B)]).toEqual([[], []]);
    }
  });

  test.each([
    ["the asker comes first", [A, B, A]],
    ["the one asked comes first", [B, A, B, A]],
  ] as const)("friends of before are carried over as each comes by, and stay friends: %s", async (_name, order) => {
    const w = await before();
    for (const did of order) {
      const other = did === A ? B : A;
      w.gone.add(other);
      await visit(w, did);
      w.gone.delete(other);
      expect(await states(w)).toEqual(FRIENDLY);
    }
    const [id] = Object.keys(left(w, A, B, REQUEST));
    expect(left(w, B, A, RESPONSE)).toMatchObject({ [String(id)]: { status: "accepted" } });
    expect([await requests(w, A), await requests(w, B)]).toEqual([[], []]);
    await w.graph.end(B, A, "friend");
    await visit(w, A, B, A, B);
    expect(await states(w)).toEqual(APART);
  });

  test("friends of before are carried over by neither while their account is inactive, and after it by both", async () => {
    const w = await before();
    w.inactive.add(A);
    await visit(w, A, A);
    expect(left(w, A, B, REQUEST)).toEqual({});
    w.inactive.delete(A);
    await visit(w, A);
    w.inactive.add(B);
    await visit(w, B, B);
    expect(left(w, B, A, RESPONSE)).toEqual({});
    w.inactive.delete(B);
    await visit(w, B);
    expect(Object.values(left(w, B, A, RESPONSE))).toMatchObject([{ status: "accepted" }]);
    expect(await states(w)).toEqual(FRIENDLY);
  });

  test("a friendship only one of them carried over so far is ended for both", async () => {
    for (const [me, other] of [
      [A, B],
      [B, A],
    ] as const) {
      const w = await before();
      w.earlier.add(B);
      await visit(w, A);
      expect(Object.keys(left(w, A, B, REQUEST))).toHaveLength(1);
      await w.graph.end(me, other, "friend");
      await visit(w, A, B, A, B);
      expect(await states(w)).toEqual(APART);
      expect([await requests(w, A), await requests(w, B)]).toEqual([[], []]);
    }
  });

  test("a notice from before puts nobody back who was taken off after a no with another app", async () => {
    const w = await before();
    await visit(w, A, B, A);
    const [[id = "", request] = []] = Object.entries(left(w, A, B, REQUEST));
    const ref = { uri: `${inboxOf(B)}/${A}/${REQUEST}/${id}`, cid: await recordCid(request) };
    const said = { $type: RESPONSE, request: ref, status: "declined", createdAt: "2026-12-03T00:00:00Z" };
    w.spaces.set(`${inboxOf(B)} ${A} ${RESPONSE} ${id}`, said);
    expect(Object.keys(left(w, B, A, OLD_NOTICE))).toHaveLength(1);
    w.list(A, FRIENDS).delete(B);
    w.gone.add(B);
    await visit(w, A);
    expect(w.list(A, FRIENDS).has(B)).toBe(false);
  });

  test("one accepted in the earlier record notes the request as it was sent", async () => {
    const w = await before();
    await visit(w, A, B, A);
    const [[id = "", sent]] = Object.entries(left(w, A, B, REQUEST)) as [[string, unknown]];
    expect(field(w.own.get(`${A} sh.unset.graph.friend ${B}`), "requests")).toEqual([
      { uri: `${inboxOf(B)}/${A}/${REQUEST}/${id}`, cid: await recordCid(sent) },
    ]);
  });

  test("one the data server will not take holds up no other", async () => {
    const w = await since(async (old) => {
      await befriend(old);
      await asks(old, A, C);
      expect(await old.graph.answer(C, A, true)).toMatchObject({ ok: true });
      await visit(old, A);
    });
    const id = String(field(w.own.get(`${A} sh.unset.graph.friend ${B}`), "requestId"));
    w.refused.add(id);
    await visit(w, A);
    expect(Object.keys(left(w, A, C, REQUEST))).toHaveLength(1);
    expect(await states(w)).toEqual(FRIENDLY);
  });

  test("a request with no id and a clock that was ahead is not shown after the unblock, and a new one is", async () => {
    const w = world();
    const key = `${inboxOf(B)} ${A} ${OLD_REQUEST} self`;
    const old = { $type: OLD_REQUEST, subject: B, createdAt: "2027-01-01T00:00:00Z" };
    await w.graph.block(B, A);
    await w.graph.unblock(B, A);
    w.spaces.set(key, old);
    expect(await requests(w, B)).toEqual([]);
    const now = w.ports.now;
    (w.ports as { now: () => string }).now = () => "2027-02-01T00:00:00Z";
    expect(await requests(w, B)).toEqual([]);
    w.spaces.set(key, { ...old, createdAt: "2027-01-02T00:00:00Z" });
    expect(await requests(w, B)).toEqual([A]);
    (w.ports as { now: () => string }).now = now;
  });
});

test("without the switch nothing of it is written, noted or read, and a friendship is made and ended as before", async () => {
  const w = anyWorld(true, false);
  const list = w.ports.reader.list.bind(w.ports.reader);
  const listed = new Set<string>();
  (w.ports.reader as { list: typeof list }).list = (...args) => {
    listed.add(args[3]);
    return list(...args);
  };
  await befriend(w);
  await visit(w, B, A);
  await w.graph.end(B, A, "friend");
  await visit(w, A, B);
  expect(await states(w)).toEqual(APART);
  expect([...w.spaces.keys()].filter((key) => key.includes("sh.unset.friendship."))).toEqual([]);
  expect([...w.own.values()].filter((record) => field(record, "requests") !== undefined)).toEqual([]);
  await asks(w, A, B);
  await w.graph.end(A, B, "friend");
  expect(await states(w)).toEqual(APART);
  expect([...w.own.values()].filter((record) => field(record, "requests") !== undefined)).toEqual([]);
  expect([...listed]).toEqual([OLD_NOTICE]);
});

describe("what someone else may write", () => {
  const response = (uri: string, status: string) => ({
    $type: RESPONSE,
    request: { uri, cid: "bafyreib2rxk3rybk3aobmv5cjuql3bm2twh4jo5uxgf5kpqcsgz7soitae" },
    status,
    createdAt: "2026-12-02T00:00:30Z",
  });
  const uriOf = (asker: Did, asked: Did, id: string) => `${inboxOf(asked)}/${asker}/${REQUEST}/${id}`;
  /** Names A's request `id` rightly, in a version that A never sent. */
  const accepts = (id: string) => response(uriOf(A, B, id), "accepted");

  test.each([
    ["accepts a request the member never made", (_id: string) => response(uriOf(A, B, "never"), "accepted"), "never"],
    ["accepts their own request", (id: string) => response(uriOf(B, A, id), "accepted"), undefined],
    ["names a request to someone else", (id: string) => response(uriOf(A, C, id), "accepted"), undefined],
    ["has another key than the request it names", (id: string) => response(uriOf(A, B, id), "accepted"), "elsewhere"],
    ["says something this version does not know", (id: string) => response(uriOf(A, B, id), "perhaps"), undefined],
  ] as const)("a response that %s changes nothing", async (_name, made, key) => {
    const w = world();
    await asks(w, A, B);
    const id = String(Object.keys(left(w, A, B, REQUEST))[0]);
    w.localMembers.delete(B);
    w.spaces.set(`${inboxOf(A)} ${B} ${RESPONSE} ${key ?? id}`, made(id));
    await visit(w, A);
    expect(await state(w, A, B)).toBe("pending");
  });

  test.each([
    ["in the inbox", (w: World, id: string) => w.spaces.set(`${inboxOf(A)} ${B} ${RESPONSE} ${id}`, accepts(id))],
    [
      "in their own records",
      (w: World, id: string) =>
        w.own.set(`${B} sh.unset.graph.friend ${A}`, {
          $type: "sh.unset.graph.friend",
          subject: A,
          state: "accepted",
          requestId: id,
          createdAt: "2026-12-02T00:00:30Z",
          requests: [accepts(id).request],
        }),
    ],
  ] as const)(
    "an acceptance of another version of the request than the one sent lets nobody in: %s",
    async (_name, put) => {
      const w = world();
      await asks(w, A, B);
      put(w, String(Object.keys(left(w, A, B, REQUEST))[0]));
      await visit(w, A, A);
      expect(await state(w, A, B)).toBe("pending");
    },
  );

  test("an acceptance of another version changes no address a friendship notes", async () => {
    const w = world();
    await befriend(w);
    const noted = () => field(w.own.get(`${A} sh.unset.graph.friend ${B}`), "requests");
    const before = noted();
    const id = String(Object.keys(left(w, A, B, REQUEST))[0]);
    w.spaces.set(`${inboxOf(A)} ${B} ${RESPONSE} ${id}`, accepts(id));
    await visit(w, A);
    expect(noted()).toEqual(before);
    expect(await states(w)).toEqual(FRIENDLY);
  });

  test("a third person's refusal ends nobody else's friendship", async () => {
    const w = world();
    await befriend(w);
    const id = String(Object.keys(left(w, A, B, REQUEST))[0]);
    w.spaces.set(`${inboxOf(A)} ${C} ${RESPONSE} ${id}`, response(uriOf(A, B, id), "declined"));
    w.spaces.set(`${inboxOf(B)} ${C} ${RESPONSE} ${id}`, response(uriOf(A, B, id), "declined"));
    await visit(w, A, B);
    expect(await states(w)).toEqual(FRIENDLY);
  });

  test.each([
    ["names a request to someone else", (id: string) => response(uriOf(A, C, id), "declined")],
    ["names a request between two others", (id: string) => response(uriOf(C, B, id), "declined")],
  ] as const)("a refusal that %s ends nothing", async (_name, made) => {
    const w = world();
    await befriend(w);
    const id = String(Object.keys(left(w, A, B, REQUEST))[0]);
    w.spaces.set(`${inboxOf(A)} ${B} ${RESPONSE} ${id}`, made(id));
    await visit(w, A);
    expect(await state(w, A, B)).toBe("accepted, listed");
  });

  test("an earlier notice that claims to be a response, and names another's request, gets that address nowhere", async () => {
    const w = world();
    await asks(w, A, B);
    w.localMembers.delete(B);
    const requestId = String(field(w.own.get(`${A} sh.unset.graph.friend ${B}`), "requestId"));
    w.spaces.set(`${inboxOf(A)} ${B} ${OLD_NOTICE} forged`, {
      $type: OLD_NOTICE,
      subject: A,
      kind: "friend-accepted",
      createdAt: "2026-12-02T00:00:30Z",
      requestId,
      peerRequestId: requestId,
      portable: true,
      ref: response(uriOf(C, B, "theirs"), "accepted").request,
    });
    await visit(w, A);
    expect(JSON.stringify([...w.own])).not.toContain("theirs");
  });

  test("an address someone puts into an earlier request is not answered", async () => {
    const w = world();
    const ref = { uri: uriOf(C, B, "theirs"), cid: "bafyreib2rxk3rybk3aobmv5cjuql3bm2twh4jo5uxgf5kpqcsgz7soitae" };
    w.spaces.set(`${inboxOf(B)} ${A} ${OLD_REQUEST} self`, {
      $type: OLD_REQUEST,
      subject: B,
      requestId: "theirs",
      createdAt: "2026-12-02T00:00:00Z",
      ref,
    });
    expect(await w.graph.answer(B, A, true)).toMatchObject({ ok: true });
    expect(left(w, B, A, RESPONSE)).toEqual({});
    expect(Object.values(left(w, B, A, OLD_NOTICE))).toMatchObject([{ kind: "friend-accepted" }]);
  });
});
