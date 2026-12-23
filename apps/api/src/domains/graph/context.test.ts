// One way to put someone on a member's list: `admit`, which records it first and checks it after. The type checker keeps
// every step in this folder to it, and the composition root hands the lists on without it (wiring/graph.ts).
import { expect, test } from "bun:test";
import { type Context, createContext, type Watch } from "./context.ts";
import { A, B, world } from "./test-world.ts";

const FOLLOWERS = "sh.unset.space.followers";

test("no step can put someone on a list past the check", () => {
  // Each is false, and does not compile, once the steps can reach the raw write.
  const past: "add" extends keyof Context["members"] ? false : true = true;
  const around: "members" extends keyof Context["ports"] ? false : true = true;
  expect([past, around]).toEqual([true, true]);
});

test("nobody is put on a list for a step that began before one of the two ended something", async () => {
  const { ports, list } = world();
  const context = createContext(ports);
  const watching: Watch = await context.watch(B, A);
  await ports.ended.begin({ actor: A, other: B, actions: ["unfollow"], askedAt: new Date().toISOString() });
  expect(await context.admit(B, A, FOLLOWERS, watching)).toEqual({ ok: false, failure: "failed" });
  expect([...list(B, FOLLOWERS)]).toEqual([]);
});

test("an addition that was sent twice stays noted, whether it stands or was taken off", async () => {
  for (const ended of [false, true]) {
    const { ports, list } = world();
    const add: typeof ports.members.add = async (owner, type, dids) => {
      for (const did of dids) list(owner, type).add(did);
      if (ended)
        await ports.ended.begin({ actor: A, other: B, actions: ["unfollow"], askedAt: new Date().toISOString() });
      return { ok: true, value: { repeated: true } };
    };
    const context = createContext({ ...ports, members: { ...ports.members, add } });
    expect((await context.admit(B, A, FOLLOWERS, await context.watch(B, A))).ok).toBe(!ended);
    expect([...list(B, FOLLOWERS)]).toEqual(ended ? [] : [A]);
    expect(await ports.ended.admissions(B)).toMatchObject([{ person: A, stale: ended }]);
  }
});
