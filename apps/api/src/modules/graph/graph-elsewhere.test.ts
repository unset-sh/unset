// Every case of graph.test.ts and every-ending.test.ts again, with everybody's data server counting as another than ours,
// so that a removal asks the other person's in a turn of its own.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createGraph, type GraphPorts } from "./graph.ts";
import { A, B, ELSEWHERE, underWay, world } from "./test-world.ts";

beforeAll(() => {
  ELSEWHERE.on = true;
  expect(world().ports.isElsewhere).toBeDefined();
});
afterAll(() => {
  ELSEWHERE.on = false;
});

test.each([true, false])(
  "a block is all there on the member's own server in the first turn (the next one comes: %p)",
  async (comes) => {
    const { graph, ports, list, own, chat } = world();
    await graph.ask(A, B, "follow");
    await graph.ask(B, A, "follow");
    await graph.ask(B, A, "friend");
    expect(await graph.answer(A, B, true)).toMatchObject({ ok: true });
    const turns: unknown[] = [];
    const asked: string[] = [];
    const seen = <G extends object>(name: string, group: G): G =>
      new Proxy(group, {
        get: (from, key) => {
          const call = Reflect.get(from, key) as (did: string, ...rest: unknown[]) => unknown;
          return (did: string, ...rest: unknown[]) => {
            if (name === "foreign" || did === B) asked.push(`${turns.length} ${name}.${String(key)}`);
            return call(did, ...rest);
          };
        },
      });
    const held: GraphPorts["serialize"] = async (_did, work, about) => {
      if (turns.push(about) > 1 && !comes) throw Object.assign(new Error("lock.timeout"), { code: "lock.timeout" });
      if (turns.length === 2) {
        expect(["followers", "friends"].filter((each) => list(A, `sh.unset.space.${each}`).has(B))).toEqual([]);
        expect([...list(A, "barred")]).toEqual([B]);
        expect(own.has(`${A} sh.unset.graph.follow ${B}`)).toBe(false);
        expect(own.get(`${A} sh.unset.graph.friend ${B}`)).toMatchObject({ state: "ended" });
        expect(chat).toEqual([`${A} ignores ${B}`]);
      }
      return work();
    };
    const apart = createGraph({
      ...ports,
      own: seen("own", ports.own),
      members: seen("members", ports.members),
      foreign: seen("foreign", ports.foreign),
      // It looks up the handle they have, at their own domain.
      untell: async (...what) => {
        asked.push(`${turns.length} untell`);
        await ports.untell?.(...what);
      },
      serialize: held,
    });
    expect(await apart.block(A, B)).toEqual({ ok: true, value: { waiting: !comes } });
    expect(turns).toEqual([{ removal: true }, { removal: true, other: B }]);
    expect(asked.filter((each) => !each.startsWith("2 "))).toEqual([]);
    expect(asked.length > 0).toBe(comes);
    expect(chat).toHaveLength(1);
    // What did not get its turn is the graph job's.
    expect((await graph.reconcile(A)).ok).toBe(true);
    expect(list(B, "sh.unset.space.followers").has(A)).toBe(false);
    expect(await ports.ended.between(A, B)).toEqual([]);
  },
);

test("somebody who does not use unset is told in the turn after that a friendship is over", async () => {
  const { graph, own, spaces, localMembers } = world();
  await graph.ask(B, A, "friend");
  expect(await graph.answer(A, B, true)).toMatchObject({ ok: true });
  localMembers.delete(B);
  spaces.clear();
  expect(await graph.end(A, B, "friend")).toEqual({ ok: true, value: { waiting: false } });
  expect([...spaces.values()]).toMatchObject([{ kind: "friend-ended", subject: B }]);
  expect(underWay(own, A)).toEqual([]);
});

// A copy of its own: Bun loads a module once for all files of a run, and would leave these cases out.
const cases = ["./graph.test.ts?elsewhere", "./every-ending.test.ts?elsewhere"];
for (const each of cases) await import(each);
