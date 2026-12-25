// What a missing profile, or one nobody could look up, means for a follow and for an ending: only a member can be
// followed, and an ending that began finishes for whoever the other person has become since.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { A, B, inboxOf, world } from "./test-world.ts";
import { FOLLOW, FRIEND, NOTICE } from "./types.ts";

type World = ReturnType<typeof world>;
const FOLLOWERS = "sh.unset.space.followers";
const FRIENDS = "sh.unset.space.friends";
const visits = async (w: World, ...who: Did[]) => {
  for (const did of who) await w.graph.reconcile(did);
};
const befriend = async (w: World) => {
  await w.graph.ask(B, A, "friend");
  await w.graph.answer(A, B, true);
  await visits(w, A, B, A, B);
  expect([w.list(A, FRIENDS).has(B), w.list(B, FRIENDS).has(A)]).toEqual([true, true]);
};
const underWay = async (w: World) => (await w.ports.ended.between(A, B)).map(({ action }) => action);

describe("a follow", () => {
  test("reaches a member by their profile alone, whether or not they ever signed in here", async () => {
    const w = world();
    w.localMembers.delete(B);
    w.profiles.set(B, "yes");
    expect((await w.graph.ask(A, B, "follow")).ok).toBe(true);
  });

  test("is refused for an account without a profile, though it signed in here", async () => {
    const w = world();
    w.profiles.set(B, "no");
    expect(await w.graph.ask(A, B, "follow")).toEqual({ ok: false, failure: "inbox_missing" });
    expect(w.own.has(`${A} ${FOLLOW} ${B}`)).toBe(false);
  });

  test("waits for another try while nobody can say whether they have one, and is not refused for good", async () => {
    const w = world();
    w.profiles.set(B, "unknown");
    expect(await w.graph.ask(A, B, "follow")).toEqual({ ok: false, failure: "pds_unreachable" });
    // Whether their host serves the account is known here and told first, as of anyone who is away.
    w.inactive.add(B);
    expect(await w.graph.ask(A, B, "follow")).toEqual({ ok: false, failure: "inbox_missing" });
  });
});

/** What became of B once the friendship or the follow was there. */
const SINCE: readonly (readonly [string, (w: World) => void])[] = [
  ["deleted their profile", (w) => void w.profiles.set(B, "no")],
  ["cannot be looked up", (w) => void w.profiles.set(B, "unknown")],
  [
    "is nobody known here, and cannot be looked up",
    (w) => {
      w.localMembers.delete(B);
      w.profiles.set(B, "unknown");
    },
  ],
];

describe.each(SINCE)("an ending with someone who %s", (_what, become) => {
  test("of a friendship is kept while their server is away, and finished when it answers", async () => {
    const w = world();
    await befriend(w);
    become(w);
    w.gone.add(B);
    expect((await w.graph.end(A, B, "friend")).ok).toBe(true);
    await visits(w, A, A);
    expect(w.list(A, FRIENDS).has(B)).toBe(false);
    // Their side still has it, so it is not over.
    expect(await underWay(w)).not.toEqual([]);
    w.gone.delete(B);
    await visits(w, B, A, B, A);
    expect([w.list(B, FRIENDS).has(A), await underWay(w)]).toEqual([false, []]);
    expect(w.own.get(`${B} ${FRIEND} ${A}`)).not.toMatchObject({ state: "accepted" });
  });

  test("of a follow is kept while their server is away, and finished when it answers", async () => {
    const w = world();
    expect((await w.graph.ask(A, B, "follow")).ok).toBe(true);
    expect(w.list(B, FOLLOWERS).has(A)).toBe(true);
    become(w);
    w.gone.add(B);
    await w.graph.end(A, B, "follow");
    await visits(w, A, A);
    expect(w.own.has(`${A} ${FOLLOW} ${B}`)).toBe(false);
    expect(await underWay(w)).not.toEqual([]);
    w.gone.delete(B);
    await visits(w, B, A, B, A);
    expect([w.list(B, FOLLOWERS).has(A), await underWay(w)]).toEqual([false, []]);
  });

  test("that they left in the member's inbox ends their own side too", async () => {
    const w = world();
    await befriend(w);
    const theirs = w.own.get(`${B} ${FRIEND} ${A}`) as Record<string, unknown>;
    become(w);
    w.spaces.set(`${inboxOf(A)} ${B} ${NOTICE} 3lzy2ji4naa2k`, {
      $type: NOTICE,
      subject: A,
      kind: "friend-ended",
      createdAt: "2026-12-02T00:59:00Z",
      requestId: theirs.requestId,
    });
    await visits(w, A);
    await visits(w, B, A, B);
    expect([w.list(A, FRIENDS).has(B), w.list(B, FRIENDS).has(A)]).toEqual([false, false]);
  });
});

test("an ending with an account that never used unset is over once they were told, and waits for no visit", async () => {
  const w = world();
  await befriend(w);
  w.localMembers.delete(B);
  w.gone.add(B);
  expect(await w.graph.end(A, B, "friend")).toEqual({ ok: true, value: { waiting: false } });
  await visits(w, A);
  expect(await underWay(w)).toEqual([]);
});
