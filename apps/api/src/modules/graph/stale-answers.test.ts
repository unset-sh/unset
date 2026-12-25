// An answer is to the request the member saw. Where another lies there by now, or their own setting hides it, a page
// drawn before that changes nothing about what lies there.
import { describe, expect, test } from "bun:test";
import { FRIEND_REQUEST } from "./types.ts";
import { A, B, createGraph, inboxOf, underWay, world } from "./test-world.ts";

type World = ReturnType<typeof world>;
const CHANGED = { ok: false, failure: "friendship_changed" } as const;
const AWAY = { ok: false, failure: "pds_unreachable" } as const;
const DONE = { ok: true, value: undefined } as const;
const friends = (w: World, of = A) => [...w.list(of, "sh.unset.space.friends")];

/** What A's inbox shows of B's: the name of the request that waits, if any. */
async function shown({ graph }: World): Promise<string | undefined> {
  const inbox = await graph.inbox(A);
  if (!inbox.ok) throw new Error(inbox.failure);
  return inbox.value.requests[0]?.request;
}
async function waiting(w: World): Promise<string> {
  const name = await shown(w);
  if (name === undefined) throw new Error("no request waits");
  return name;
}
/** B takes back what they asked and asks anew. */
async function askAnew({ graph }: World) {
  expect((await graph.end(B, A, "friend")).ok).toBe(true);
  expect((await graph.ask(B, A, "friend")).ok).toBe(true);
}
const prefer = (w: World, friendRequests: string) =>
  w.own.set(`${A} sh.unset.preferences self`, { privacy: { friendRequests } });
/** Nobody reads B's repo until the function this answers is called: each try comes to `reason`. */
function away({ ports }: World, reason: "unavailable" | "forbidden" | "not_found" = "unavailable"): () => void {
  const reader = { ...ports.reader };
  const none = () => Promise.resolve({ ok: false, reason } as const);
  Object.assign(ports.reader, { read: none, list: none });
  return () => void Object.assign(ports.reader, reader);
}
/** Nor is A's own server reached. */
function ownAway({ ports }: World): () => void {
  const own = { ...ports.own };
  const none = () => Promise.resolve(AWAY);
  Object.assign(ports.own, { get: none, getAll: none, list: none, put: none, remove: none, refuseLate: none });
  return () => void Object.assign(ports.own, own);
}
/** A yes of A's to `name` that puts B on no list, which the graph job has to finish. */
async function yesThatFails(w: World, name: string) {
  const members = { ...w.ports.members };
  w.ports.members.add = () => Promise.resolve(AWAY);
  expect((await createGraph(w.ports).answer(A, B, true, name)).ok).toBe(false);
  Object.assign(w.ports.members, members);
  expect(underWay(w.own, A)).toHaveLength(1);
}

describe.each([
  ["in the records of before", false],
  ["in the records other apps read", true],
])("an answer from an older page, %s", (_form, portable) => {
  async function asked() {
    const w = world(true, portable);
    await w.graph.ask(B, A, "friend");
    return { w, first: await waiting(w) };
  }

  test.each([
    ["yes", true],
    ["no", false],
  ])("a %s to a request that was replaced leaves the new one waiting, untouched", async (_answer, approved) => {
    const { w, first } = await asked();
    await askAnew(w);
    const second = await waiting(w);
    expect(second).not.toBe(first);
    const before = [new Map(w.own), new Map(w.spaces), [...w.told]];
    expect(await w.graph.answer(A, B, approved, first)).toEqual(CHANGED);
    expect([w.own, w.spaces, w.told]).toEqual(before as never);
    expect(friends(w)).toEqual([]);
    await w.graph.reconcile(A);
    expect(await shown(w)).toBe(second);
    expect(await w.graph.answer(A, B, true, second)).toEqual(DONE);
    expect(friends(w)).toEqual([B]);
  });

  test.each([
    ["yes", true],
    ["no", false],
  ])("a %s to a request that was withdrawn is refused", async (_answer, approved) => {
    const { w, first } = await asked();
    await w.graph.end(B, A, "friend");
    expect(await w.graph.answer(A, B, approved, first)).toEqual(CHANGED);
    expect(friends(w)).toEqual([]);
  });

  test("a no said while the other person's server was away is to that request alone", async () => {
    const { w, first } = await asked();
    const back = away(w);
    expect((await createGraph(w.ports).answer(A, B, false, first)).ok).toBe(true);
    back();
    expect(await shown(w)).toBeUndefined();
    await w.graph.reconcile(A);
    expect(await shown(w)).toBeUndefined();
    await askAnew(w);
    expect(await shown(w)).not.toBe(first);
    expect(await w.graph.answer(A, B, true, await waiting(w))).toEqual(DONE);
  });

  test("a no said while the other person's server was away leaves the request that had replaced it", async () => {
    const { w, first } = await asked();
    await askAnew(w);
    const second = await waiting(w);
    const back = away(w);
    expect((await createGraph(w.ports).answer(A, B, false, first)).ok).toBe(true);
    back();
    expect(await shown(w)).toBe(second);
    await w.graph.reconcile(A);
    expect(await shown(w)).toBe(second);
  });

  test("a no kept while the member's server was away leaves the request that had replaced it", async () => {
    const { w, first } = await asked();
    await askAnew(w);
    const second = await waiting(w);
    const back = ownAway(w);
    expect(await createGraph(w.ports).answer(A, B, false, first)).toEqual({ ok: true, value: { waiting: true } });
    back();
    expect(await shown(w)).toBe(second);
    await w.graph.reconcile(A);
    expect(await shown(w)).toBe(second);
    expect(await w.graph.answer(A, B, true, second)).toEqual(DONE);
    expect(friends(w)).toEqual([B]);
  });

  test("a no takes back the yes to that request, and leaves the one that replaced it", async () => {
    const { w, first } = await asked();
    await yesThatFails(w, first);
    await askAnew(w);
    expect((await w.graph.answer(A, B, false, first)).ok).toBe(true);
    await w.graph.reconcile(A);
    expect(underWay(w.own, A)).toEqual([]);
    expect(friends(w)).toEqual([]);
    expect(await shown(w)).toBeDefined();
    expect(await shown(w)).not.toBe(first);
  });

  test("a no to the request that replaced it answers that one, and takes back the yes from before", async () => {
    const { w, first } = await asked();
    await yesThatFails(w, first);
    await askAnew(w);
    const second = await waiting(w);
    expect((await w.graph.answer(A, B, false, second)).ok).toBe(true);
    await w.graph.reconcile(A);
    expect(underWay(w.own, A)).toEqual([]);
    expect(friends(w)).toEqual([]);
    expect(await shown(w)).toBeUndefined();
  });

  test("a no to the request of before leaves a yes to the one that replaced it", async () => {
    const { w, first } = await asked();
    await askAnew(w);
    await yesThatFails(w, await waiting(w));
    expect(await w.graph.answer(A, B, false, first)).toMatchObject({ ok: false });
    await w.graph.reconcile(A);
    expect(friends(w)).toEqual([B]);
  });

  test.each([
    ["nobody may ask any more", (w: World) => void prefer(w, "nobody")],
    [
      "only followers may ask, and they are none any more",
      async (w: World) => {
        await w.graph.end(B, A, "follow");
        prefer(w, "followers");
      },
    ],
  ])("a yes is refused when %s, and works again with the setting", async (_what, narrow) => {
    const { w, first } = await asked();
    await w.graph.ask(B, A, "follow");
    await narrow(w);
    expect(await shown(w)).toBeUndefined();
    const before = new Map(w.own);
    expect(await w.graph.answer(A, B, true, first)).toEqual(CHANGED);
    expect(w.own).toEqual(before);
    expect(friends(w)).toEqual([]);
    prefer(w, "anyone");
    expect(await shown(w)).toBe(first);
    expect(await w.graph.answer(A, B, true, first)).toEqual(DONE);
    expect(friends(w)).toEqual([B]);
  });

  test("a yes still works for a follower when only followers may ask, and a no whoever may", async () => {
    const { w, first } = await asked();
    await w.graph.ask(B, A, "follow");
    prefer(w, "followers");
    expect(await w.graph.answer(A, B, true, first)).toEqual(DONE);
    const other = await asked();
    prefer(other.w, "nobody");
    expect(await other.w.graph.answer(A, B, false, other.first)).toEqual(DONE);
    prefer(other.w, "anyone");
    expect(await shown(other.w)).toBeUndefined();
  });

  test.each([
    ["yes", true],
    ["no", false],
  ])("a %s sent again after its reply was lost comes to the same, whatever the setting is by then", async (_a, yes) => {
    const { w, first } = await asked();
    expect(await w.graph.answer(A, B, yes, first)).toEqual(DONE);
    prefer(w, "nobody");
    const before = [new Map(w.own), new Map(w.spaces), [...w.told]];
    expect(await w.graph.answer(A, B, yes, first)).toEqual(DONE);
    expect([w.own, w.spaces, w.told]).toEqual(before as never);
    expect(friends(w)).toEqual(yes ? [B] : []);
  });

  test("a no to somebody who is a friend by now says so", async () => {
    const { w, first } = await asked();
    expect(await w.graph.answer(A, B, true, first)).toEqual(DONE);
    expect(await w.graph.answer(A, B, false, first)).toEqual({ ok: false, failure: "already_friends" });
  });

  test("a request without an id is known by its version, and one that replaced it is another", async () => {
    const w = world(true, portable);
    const leave = (createdAt: string) =>
      w.spaces.set(`${inboxOf(A)} ${B} ${FRIEND_REQUEST} self`, { $type: FRIEND_REQUEST, subject: A, createdAt });
    leave("2026-12-01T00:00:00.000Z");
    const first = await waiting(w);
    leave("2026-12-01T00:00:01.000Z");
    const second = await waiting(w);
    expect(second).not.toBe(first);
    for (const approved of [true, false]) expect(await w.graph.answer(A, B, approved, first)).toEqual(CHANGED);
    expect(await shown(w)).toBe(second);
    expect(await w.graph.answer(A, B, true, second)).toEqual(DONE);
    expect(friends(w)).toEqual([B]);
  });

  test.each([
    ["the other person's server is away", (w: World) => away(w), AWAY],
    ["the member's own server is away", (w: World) => ownAway(w), CHANGED],
    ["both can be read", () => () => undefined, CHANGED],
  ])(
    "a no to a request without an id leaves a yes on its way to the one that replaced it, when %s",
    async (_what, cut, said) => {
      const w = world(true, portable);
      const leave = (createdAt: string) =>
        w.spaces.set(`${inboxOf(A)} ${B} ${FRIEND_REQUEST} self`, { $type: FRIEND_REQUEST, subject: A, createdAt });
      leave("2026-12-01T00:00:00.000Z");
      const first = await waiting(w);
      leave("2026-12-01T00:00:01.000Z");
      await yesThatFails(w, await waiting(w));
      const before = [new Map(w.own), await w.ports.ended.between(A, B)];
      const back = cut(w);
      expect(await createGraph(w.ports).answer(A, B, false, first)).toEqual(said);
      back();
      expect([w.own, await w.ports.ended.between(A, B)]).toEqual(before);
      await w.graph.reconcile(A);
      expect(friends(w)).toEqual([B]);
    },
  );

  test.each([
    ["unavailable", AWAY],
    ["forbidden", { ok: false, failure: "failed" }],
  ] as const)(
    "a no to a request without an id that cannot be read (%s) does nothing and says so, and goes through once it can",
    async (reason, said) => {
      const w = world(true, portable);
      const request = { $type: FRIEND_REQUEST, subject: A, createdAt: "2026-12-01T00:00:00.000Z" };
      w.spaces.set(`${inboxOf(A)} ${B} ${FRIEND_REQUEST} self`, request);
      const first = await waiting(w);
      const back = away(w, reason);
      expect(await createGraph(w.ports).answer(A, B, false, first)).toEqual(said);
      back();
      expect(await shown(w)).toBe(first);
      expect(await w.graph.answer(A, B, false, first)).toEqual(DONE);
      expect(await shown(w)).toBeUndefined();
    },
  );

  test("a no takes back a yes on its way to the same request without an id", async () => {
    const w = world(true, portable);
    const request = { $type: FRIEND_REQUEST, subject: A, createdAt: "2026-12-01T00:00:00.000Z" };
    w.spaces.set(`${inboxOf(A)} ${B} ${FRIEND_REQUEST} self`, request);
    const first = await waiting(w);
    await yesThatFails(w, first);
    expect((await w.graph.answer(A, B, false, first)).ok).toBe(true);
    await w.graph.reconcile(A);
    expect(underWay(w.own, A)).toEqual([]);
    expect(friends(w)).toEqual([]);
    expect(await shown(w)).toBeUndefined();
  });

  test.each([
    ["takes back a yes from before it", true],
    ["says nothing about the new one", false],
  ])("a no that waits, to a request without an id that is replaced meanwhile, %s", async (_what, approved) => {
    const w = world(true, portable);
    const leave = (createdAt: string) =>
      w.spaces.set(`${inboxOf(A)} ${B} ${FRIEND_REQUEST} self`, { $type: FRIEND_REQUEST, subject: A, createdAt });
    leave("2026-12-01T00:00:00.000Z");
    const first = await waiting(w);
    if (approved) await yesThatFails(w, first);
    const ownBack = ownAway(w);
    expect(await createGraph(w.ports).answer(A, B, false, first)).toEqual({ ok: true, value: { waiting: true } });
    const back = away(w);
    ownBack();
    await w.graph.reconcile(A);
    leave("2026-12-01T00:00:01.000Z");
    await w.graph.reconcile(A);
    back();
    await w.graph.reconcile(A);
    expect(friends(w)).toEqual([]);
    if (approved) return;
    const second = await waiting(w);
    expect(second).not.toBe(first);
    expect(await w.graph.answer(A, B, true, second)).toEqual(DONE);
    expect(friends(w)).toEqual([B]);
  });

  test("a no to a request without an id does not reach the yes to one that replaces it while the no is on its way", async () => {
    const w = world(true, portable);
    // One turn at a time, as every replica takes them.
    let turn: Promise<unknown> = Promise.resolve();
    const serialize = <T>(_me: string, work: () => Promise<T>): Promise<T> => {
      const mine = turn.then(work);
      turn = mine.catch(() => undefined);
      return mine;
    };
    const ports = { ...w.ports, serialize };
    const leave = (createdAt: string) =>
      w.spaces.set(`${inboxOf(A)} ${B} ${FRIEND_REQUEST} self`, { $type: FRIEND_REQUEST, subject: A, createdAt });
    leave("2026-12-01T00:00:00.000Z");
    const first = await waiting(w);
    const reader = { ...w.ports.reader };
    let yes: Promise<unknown> | undefined;
    // Right after the no has read the request it is to, B replaces it and A says yes to the new one, which has to wait.
    w.ports.reader.read = async (...args) => {
      const found = await reader.read(...args);
      if (yes === undefined && args[3] === FRIEND_REQUEST) {
        leave("2026-12-02T00:30:00.000Z");
        Object.assign(w.ports.reader, reader);
        const members = { ...w.ports.members };
        w.ports.members.add = () => Promise.resolve(AWAY);
        yes = waiting(w)
          .then((second) => createGraph(ports).answer(A, B, true, second))
          .finally(() => Object.assign(w.ports.members, members));
        await Promise.race([yes, Bun.sleep(20)]);
      }
      return found;
    };
    await createGraph(ports).answer(A, B, false, first);
    await yes;
    await w.graph.reconcile(A);
    // Accepted, or still there to be answered where the yes was refused: never declined.
    if (friends(w).length === 0) expect(await w.graph.answer(A, B, true, await waiting(w))).toEqual(DONE);
    expect(friends(w)).toEqual([B]);
  });

  test.each(["unavailable", "forbidden"] as const)(
    "a no that waits stays until the request without an id can be read again, when that is %s",
    async (reason) => {
      const w = world(true, portable);
      const leave = (createdAt: string) =>
        w.spaces.set(`${inboxOf(A)} ${B} ${FRIEND_REQUEST} self`, { $type: FRIEND_REQUEST, subject: A, createdAt });
      leave("2026-12-01T00:00:00.000Z");
      const first = await waiting(w);
      const ownBack = ownAway(w);
      expect(await createGraph(w.ports).answer(A, B, false, first)).toEqual({ ok: true, value: { waiting: true } });
      ownBack();
      const back = away(w, reason);
      await w.graph.reconcile(A);
      expect(await w.ports.ended.between(A, B)).toHaveLength(1);
      back();
      await w.graph.reconcile(A);
      expect(await w.ports.ended.between(A, B)).toEqual([]);
      expect(await shown(w)).toBeUndefined();
    },
  );

  test.each([
    ["refused", "forbidden"],
    ["gone", "not_found"],
  ] as const)(
    "a no that waits, its request without an id %s when it is looked at, hides no later one",
    async (_w, reason) => {
      const w = world(true, portable);
      const leave = (createdAt: string) =>
        w.spaces.set(`${inboxOf(A)} ${B} ${FRIEND_REQUEST} self`, { $type: FRIEND_REQUEST, subject: A, createdAt });
      leave("2026-12-01T00:00:00.000Z");
      const first = await waiting(w);
      const ownBack = ownAway(w);
      expect(await createGraph(w.ports).answer(A, B, false, first)).toEqual({ ok: true, value: { waiting: true } });
      ownBack();
      const back = away(w, reason);
      await w.graph.reconcile(A);
      back();
      leave("2026-12-01T00:00:01.000Z");
      await w.graph.reconcile(A);
      expect(await waiting(w)).not.toBe(first);
    },
  );

  test("whatever id somebody chose, a no that waits fits in its row", async () => {
    const w = world(true, portable);
    const requestId = '"'.repeat(128);
    const createdAt = "2026-12-01T00:00:00.000Z";
    w.spaces.set(`${inboxOf(A)} ${B} ${FRIEND_REQUEST} self`, {
      $type: FRIEND_REQUEST,
      subject: A,
      requestId,
      createdAt,
    });
    const first = await waiting(w);
    await yesThatFails(w, first);
    const own = { ...w.ports.own };
    w.ports.own.refuseLate = () => Promise.resolve(AWAY);
    expect(await createGraph(w.ports).answer(A, B, false, first)).toEqual({ ok: true, value: { waiting: true } });
    const [row] = await w.ports.ended.between(A, B);
    // The check on app.access_ended.record.
    expect(JSON.stringify((row as { record: unknown }).record).length).toBeLessThanOrEqual(512);
    Object.assign(w.ports.own, own);
    await w.graph.reconcile(A);
    expect(underWay(w.own, A)).toEqual([]);
    expect(friends(w)).toEqual([]);
    expect(await shown(w)).toBeUndefined();
  });
});
