// What a member ends while another app has their private space open. Nothing new is stored there (docs/protocol/spaces.md),
// so the records wait, but whoever loses access is off the lists at once.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { A, B, inboxOf, world } from "./test-world.ts";
import { ANSWER, BLOCK, DELIVERY, FOLLOW, FRIEND, NOTICE } from "./types.ts";

type World = ReturnType<typeof world>;
const WAITING = { ok: true, value: { waiting: true } } as const;
const LISTS = ["followers", "friends", "chosen"] as const;
/** The lists of `owner` that `other` is on. */
const on = (w: World, owner: Did, other: Did) =>
  LISTS.filter((type) => w.list(owner, `sh.unset.space.${type}`).has(other));
const record = (w: World, did: Did, collection: string, rkey: string) => w.own.get(`${did} ${collection} ${rkey}`);
const unfinished = async (w: World) =>
  (await w.ports.ended.between(A, B)).flatMap((row) => ("state" in row ? [row.action] : []));
const visits = async (w: World) => {
  for (const did of [A, B, A, B]) await w.graph.reconcile(did);
};
/** The kinds of notice `from` left in the inbox of `to`. */
const told = (w: World, from: Did, to: Did) =>
  [...w.spaces]
    .filter(([key]) => key.startsWith(`${inboxOf(to)} ${from} ${NOTICE} `))
    .map(([, value]) => (value as { kind: string }).kind);

/** A and B are friends and follow each other, and A chose B. */
async function close() {
  const w = world();
  for (const [me, other] of [
    [A, B],
    [B, A],
  ] as const)
    expect(await w.graph.ask(me, other, "follow")).toMatchObject({ ok: true });
  expect(await w.graph.ask(B, A, "friend")).toMatchObject({ ok: true });
  expect(await w.graph.answer(A, B, true)).toMatchObject({ ok: true });
  expect(await w.graph.choose(A, B, true)).toMatchObject({ ok: true });
  await visits(w);
  expect([on(w, A, B), on(w, B, A)]).toEqual([[...LISTS], ["followers", "friends"]]);
  return w;
}

describe("while the member's private space is open to others", () => {
  test("a block takes the person off every list and bars them, and is finished once the space is closed", async () => {
    const w = await close();
    w.open.add(A);
    expect(await w.graph.block(A, B)).toEqual(WAITING);
    const shut = () => [on(w, A, B), w.list(A, "barred").has(B), record(w, A, FOLLOW, B)];
    expect(shut()).toEqual([[], true, undefined]);
    // Whom the member blocked is not for others to read.
    expect(record(w, A, BLOCK, B)).toBeUndefined();
    await visits(w);
    expect(shut()).toEqual([[], true, undefined]);
    expect(await unfinished(w)).toContain("block");
    w.open.delete(A);
    await visits(w);
    expect(await unfinished(w)).toEqual([]);
    expect(record(w, A, BLOCK, B)).toMatchObject({ subject: B });
    expect(record(w, A, FRIEND, B)).toMatchObject({ state: "ended" });
    // Told as anyone taken off the followers is, though they were off the list by then.
    expect(told(w, A, B)).toContain("follower-removed");
    expect(on(w, B, A)).toEqual([]);
  });

  test("the end of a friendship takes the friend off the list, and is told once the space is closed", async () => {
    const w = await close();
    w.open.add(A);
    expect(await w.graph.end(A, B, "friend")).toEqual(WAITING);
    expect(on(w, A, B)).toEqual(["followers", "chosen"]);
    await visits(w);
    expect(on(w, A, B)).toEqual(["followers", "chosen"]);
    expect(await unfinished(w)).toEqual(["end_friendship"]);
    w.open.delete(A);
    await visits(w);
    expect(await unfinished(w)).toEqual([]);
    expect(record(w, B, FRIEND, A)).toMatchObject({ state: "ended" });
    expect([on(w, A, B), on(w, B, A)]).toEqual([["followers", "chosen"], ["followers"]]);
  });

  test("a no after a yes that was still under way takes the person off the friends", async () => {
    const w = world();
    expect(await w.graph.ask(B, A, "friend")).toMatchObject({ ok: true });
    const put = w.ports.foreign.put.bind(w.ports.foreign);
    Object.assign(w.ports.foreign, { put: () => Promise.resolve({ ok: false, failure: "pds_unreachable" }) });
    await w.graph.answer(A, B, true);
    Object.assign(w.ports.foreign, { put });
    expect(on(w, A, B)).toEqual(["friends"]);
    w.open.add(A);
    expect(await w.graph.answer(A, B, false)).toEqual(WAITING);
    expect(on(w, A, B)).toEqual([]);
    await visits(w);
    expect(on(w, A, B)).toEqual([]);
    w.open.delete(A);
    await visits(w);
    expect(await unfinished(w)).toEqual([]);
    expect(record(w, A, ANSWER, `friend:${B}`)).toMatchObject({ answer: "denied" });
    expect([on(w, A, B), on(w, B, A)]).toEqual([[], []]);
  });

  test("an unfollow deletes the follow and leaves the other's list, and they are told once the space is closed", async () => {
    const w = await close();
    w.open.add(A);
    expect(await w.graph.end(A, B, "follow")).toEqual(WAITING);
    const gone = () => [record(w, A, FOLLOW, B), on(w, B, A)];
    expect(gone()).toEqual([undefined, ["friends"]]);
    // Nothing notes whose inbox to clear later, so nothing is left there yet.
    expect(told(w, A, B)).not.toContain("follow-ended");
    await visits(w);
    expect(await unfinished(w)).toEqual(["unfollow"]);
    w.open.delete(A);
    await visits(w);
    expect(gone()).toEqual([undefined, ["friends"]]);
    expect(told(w, A, B)).toContain("follow-ended");
    expect([...w.own].filter(([key]) => key.startsWith(`${A} ${DELIVERY} `)).map(([, value]) => value)).toContainEqual(
      expect.objectContaining({ subject: B, kind: "follow-ended" }),
    );
    expect(await unfinished(w)).toEqual([]);
  });

  test("a visit bars someone another app blocked, and takes them off every list", async () => {
    const w = await close();
    w.own.set(`${A} ${BLOCK} ${B}`, { $type: BLOCK, subject: B, createdAt: "2026-12-02T01:00:00Z" });
    w.open.add(A);
    await w.graph.reconcile(A);
    expect([on(w, A, B), w.list(A, "barred").has(B)]).toEqual([[], true]);
  });

  test("a no that crossed the member's yes takes the person off the friends with the member's next visit", async () => {
    const w = world(true, true);
    await w.graph.ask(A, B, "friend");
    await w.graph.ask(B, A, "friend");
    await Promise.all([w.graph.answer(A, B, true), w.graph.answer(B, A, false)]);
    expect(on(w, A, B)).toEqual(["friends"]);
    w.open.add(A);
    await w.graph.reconcile(A);
    expect(on(w, A, B)).toEqual([]);
    w.open.delete(A);
    await visits(w);
    expect([on(w, A, B), on(w, B, A)]).toEqual([[], []]);
  });

  test("a friend who ended it is off the member's list with the member's next visit", async () => {
    const w = await close();
    w.open.add(A);
    expect(await w.graph.end(B, A, "friend")).toMatchObject({ ok: true });
    await visits(w);
    expect(on(w, A, B)).toEqual(["followers", "chosen"]);
    w.open.delete(A);
    await visits(w);
    expect(record(w, A, FRIEND, B)).toMatchObject({ state: "ended" });
    expect(await unfinished(w)).toEqual([]);
  });
});
