// Ending the friendship a page was drawn for. The page may be old: by the time it is pressed that friendship can be over
// and another one with the same person begun, which the member did not mean.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { A, B, inboxOf, underWay, world } from "./test-world.ts";
import { FRIEND, NOTICE, type State } from "./types.ts";

type World = ReturnType<typeof world>;
type Sides = readonly (State | boolean)[];
const FRIENDS = "sh.unset.space.friends";
const CHANGED = { ok: false, failure: "friendship_changed" } as const;
const NOW = { ok: true, value: { waiting: false } } as const;
const BOTH: Sides = ["accepted", "accepted", true, true];
const NEITHER: Sides = ["none", "none", false, false];
const visits = async (w: World) => {
  for (const did of [A, B, A, B]) await w.graph.reconcile(did);
};
const other = (me: Did) => (me === A ? B : A);
const shown = async (w: World, me: Did) => {
  const read = await w.graph.relationship(me, other(me));
  if (!read.ok) throw new Error(read.failure);
  return read.value;
};
const sides = async (w: World): Promise<Sides> => [
  (await shown(w, A)).friend,
  (await shown(w, B)).friend,
  w.list(A, FRIENDS).has(B),
  w.list(B, FRIENDS).has(A),
];
const befriend = async (w: World) => {
  await w.graph.ask(B, A, "friend");
  await w.graph.answer(A, B, true);
  await visits(w);
  expect(await sides(w)).toEqual(BOTH);
};
/** The friendship `me`'s page shows, as the page sends it back. */
const named = async (w: World, me: Did): Promise<string> => {
  const { friendship } = await shown(w, me);
  expect(friendship).toBeString();
  return friendship as string;
};
const notices = (w: World) => [...w.spaces.keys()].filter((key) => key.includes(` ${NOTICE} `)).sort();
const EITHER = [
  ["who accepted", A],
  ["who asked", B],
] as const;

describe.each(EITHER)("ended by the one %s", (_who, me) => {
  test("an old page does not end a newer friendship with the same person", async () => {
    const w = world();
    await befriend(w);
    const old = await named(w, me);
    await w.graph.end(other(me), me, "friend");
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
    await befriend(w);
    const before = notices(w);
    expect(await w.graph.end(me, other(me), "friend", old)).toEqual(CHANGED);
    expect(await w.ports.ended.between(A, B)).toEqual([]);
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
    expect(notices(w)).toEqual(before);
    // The page as it is now does.
    expect(await w.graph.end(me, other(me), "friend", await named(w, me))).toEqual(NOW);
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
  });

  test("the friendship it shows ends, and a second press of the same page changes nothing", async () => {
    const w = world();
    await befriend(w);
    const friendship = await named(w, me);
    expect(await w.graph.end(me, other(me), "friend", friendship)).toEqual(NOW);
    await visits(w);
    const before = notices(w);
    expect(await w.graph.end(me, other(me), "friend", friendship)).toEqual(NOW);
    expect([await sides(w), notices(w)]).toEqual([NEITHER, before]);
  });

  test("while the member's server is away it holds at once, and ends only what was named", async () => {
    for (const newer of [false, true]) {
      const w = world();
      await befriend(w);
      const friendship = await named(w, me);
      if (newer) {
        await w.graph.end(other(me), me, "friend");
        await visits(w);
        await befriend(w);
      }
      const get = w.ports.own.get.bind(w.ports.own);
      Object.assign(w.ports.own, { get: async () => ({ ok: false, failure: "pds_unreachable" }) });
      expect(await w.graph.end(me, other(me), "friend", friendship)).toEqual({ ok: true, value: { waiting: true } });
      expect(w.list(me, FRIENDS).has(other(me))).toBe(false);
      Object.assign(w.ports.own, { get });
      await visits(w);
      await visits(w);
      expect(await sides(w)).toEqual(newer ? BOTH : NEITHER);
      expect(await w.ports.ended.between(A, B)).toEqual([]);
    }
  });
});

test("an old page does not withdraw a newer request", async () => {
  const w = world();
  await w.graph.ask(A, B, "friend");
  const old = await named(w, A);
  expect(await w.graph.end(A, B, "friend", old)).toEqual(NOW);
  await w.graph.ask(A, B, "friend");
  expect(await w.graph.end(A, B, "friend", old)).toEqual(CHANGED);
  expect((await shown(w, A)).friend).toBe("pending");
  expect([...w.spaces.keys()].some((key) => key.startsWith(`${inboxOf(B)} ${A} sh.unset.graph.friendRequest`))).toBe(
    true,
  );
});

test.each([false, true])(
  "an old page leaves a yes to a newer request alone while it is under way (%s)",
  async (settling) => {
    const w = world();
    await befriend(w);
    const old = await named(w, A);
    await w.graph.end(A, B, "friend", old);
    if (settling) {
      w.own.set(`${B} ${FRIEND} ${A}`, { ...(w.own.get(`${B} ${FRIEND} ${A}`) as object), state: "ended" });
      expect(await w.ports.ended.between(A, B)).toMatchObject([{ state: "settling" }]);
    } else await visits(w);
    await w.graph.ask(B, A, "friend");
    const put = w.ports.own.put.bind(w.ports.own);
    const away: typeof put = async (did, collection, rkey, value) =>
      collection === FRIEND && did === A
        ? { ok: false, failure: "pds_unreachable" }
        : put(did, collection, rkey, value);
    Object.assign(w.ports.own, { put: away });
    await w.graph.answer(A, B, true);
    Object.assign(w.ports.own, { put });
    expect(underWay(w.own, A)).toHaveLength(1);
    expect(await w.graph.end(A, B, "friend", old)).toEqual(NOW);
    await visits(w);
    expect(await sides(w)).toEqual(BOTH);
  },
);

test("a second press goes on with an ending that is not finished", async () => {
  const w = world();
  await befriend(w);
  const friendship = await named(w, A);
  const remove = w.ports.members.remove.bind(w.ports.members);
  Object.assign(w.ports.members, { remove: async () => ({ ok: false, failure: "pds_unreachable" }) });
  const WAITING = { ok: true, value: { waiting: true } } as const;
  expect(await w.graph.end(A, B, "friend", friendship)).toEqual(WAITING);
  const mine = w.own.get(`${A} ${FRIEND} ${B}`) as object;
  w.own.set(`${A} ${FRIEND} ${B}`, { ...mine, state: "ended" });
  expect(await w.graph.end(A, B, "friend", friendship)).toEqual(WAITING);
  Object.assign(w.ports.members, { remove });
  expect(await w.graph.end(A, B, "friend", friendship)).toEqual(NOW);
  expect(w.list(A, FRIENDS).has(B)).toBe(false);
  expect(await w.ports.ended.between(A, B)).toMatchObject([{ state: "settling" }]);
});

test("of two requests that crossed, either names the friendship", async () => {
  for (const by of ["requestId", "peerRequestId"] as const) {
    const w = world();
    await w.graph.ask(A, B, "friend");
    await w.graph.ask(B, A, "friend");
    await w.graph.answer(A, B, true);
    await visits(w);
    const record = w.own.get(`${A} ${FRIEND} ${B}`) as Record<string, unknown>;
    const id = record[by] ?? record["requestId"];
    expect(await w.graph.end(A, B, "friend", id as string)).toEqual(NOW);
    await visits(w);
    expect(await sides(w)).toEqual(NEITHER);
  }
});

test("a page that names none ends what there is, as before, and none is named where there is none", async () => {
  const w = world();
  await befriend(w);
  expect(await w.graph.end(A, B, "friend")).toEqual(NOW);
  await visits(w);
  expect(await sides(w)).toEqual(NEITHER);
  expect(await shown(w, A)).not.toHaveProperty("friendship");
});
