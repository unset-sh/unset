// Letting someone in is several steps, and another copy of the API may shut them out between any two of them. Each case is
// run twice for every call the change makes. Just before that call the other copy is asked to shut them out: once this one
// has lost its lock, so the other does all of it at once, and once it has not, so the other waits. What was asked for last
// holds, wherever that falls.
import { expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createGraph, type GraphPorts } from "./graph.ts";
import { A, B, world } from "./test-world.ts";

type World = ReturnType<typeof world>;
type Graph = World["graph"];

const FOLLOW = "sh.unset.graph.follow";
const BLOCK = "sh.unset.graph.block";
const WRITES = ["put", "remove", "add", "bar", "ensure"];

type Hold = <T>(work: () => Promise<T>) => Promise<T>;
/** One at a time, in the order asked. */
function mutex(): Hold {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const run = last.then(work);
    last = run.catch(() => undefined);
    return run;
  };
}

/** A copy of the API over `ports`. Just before its call number `at`, `then` runs, and it loses its lock when `cut`. */
function overtaken(ports: GraphPorts, hold: Hold, at: number, cut: boolean, then: () => Promise<unknown>) {
  let calls = 0;
  let turn = { held: false };
  const step = async () => {
    calls += 1;
    if (calls !== at) return;
    if (cut) turn.held = false;
    await then();
  };
  const through = <T extends object>(port: T): T =>
    Object.fromEntries(
      Object.entries(port).map(([name, call]) => [
        name,
        async (...args: unknown[]) => {
          await step();
          // As the write lease of the wiring: no write leaves once the lock is gone (libs/atproto/pds/write-check.ts).
          if (WRITES.includes(name) && !turn.held) return { ok: false, failure: "pds_unreachable" };
          return (call as (...given: unknown[]) => unknown)(...args);
        },
      ]),
    ) as T;
  const graph = createGraph({
    ...ports,
    own: through(ports.own),
    foreign: through(ports.foreign),
    members: through(ports.members),
    reader: through(ports.reader),
    ended: through(ports.ended),
    ...(ports.published === undefined ? {} : { published: through(ports.published) }),
    chat: async (me, other, on) => {
      await step();
      return (on || turn.held) && ports.chat?.(me, other, on) !== undefined;
    },
    serialize: (_did, work) =>
      hold(() => {
        turn = { held: true };
        return work();
      }),
  });
  return { graph, reached: () => calls >= at };
}

const befriend = async ({ graph }: World) => {
  await graph.ask(A, B, "friend");
  await graph.answer(B, A, true);
  await graph.reconcile(A);
};
const onList = (w: World, owner: Did, type: string, person: Did) => w.list(owner, `sh.unset.space.${type}`).has(person);
const blocked = (w: World) => ({
  record: w.own.has(`${A} ${BLOCK} ${B}`),
  barred: w.list(A, "barred").has(B),
  chat: w.chat.at(-1),
});
const STILL_BLOCKED = { record: true, barred: true, chat: `${A} ignores ${B}` };

type Case = {
  readonly before: (w: World) => Promise<unknown>;
  readonly letIn: (graph: Graph) => Promise<unknown>;
  readonly shutOut: (graph: Graph) => Promise<unknown>;
  readonly holds: (w: World) => unknown;
  readonly expected: unknown;
};
const cases: Record<string, Case> = {
  "an unblock, and a newer block": {
    before: ({ graph }) => graph.block(A, B),
    letIn: (graph) => graph.unblock(A, B),
    shutOut: (graph) => graph.block(A, B),
    holds: blocked,
    expected: STILL_BLOCKED,
  },
  "an unblock that first finishes a half-done block, and a newer block": {
    before: async ({ graph, own }) => {
      await graph.block(A, B);
      own.set(`${A} ${FOLLOW} ${B}`, { subject: B, state: "accepted", createdAt: "2026-12-01T00:00:00Z" });
    },
    letIn: (graph) => graph.unblock(A, B),
    shutOut: (graph) => graph.block(A, B),
    holds: blocked,
    expected: STILL_BLOCKED,
  },
  "accepting a friend, and blocking them": {
    before: ({ graph }) => graph.ask(B, A, "friend"),
    letIn: (graph) => graph.answer(A, B, true),
    shutOut: (graph) => graph.block(A, B),
    holds: (w) => onList(w, A, "friends", B),
    expected: false,
  },
  "a visit that finishes a friendship, and ending it": {
    before: async ({ graph }) => {
      await graph.ask(A, B, "friend");
      await graph.answer(B, A, true);
    },
    letIn: (graph) => graph.reconcile(A),
    shutOut: (graph) => graph.end(A, B, "friend"),
    holds: (w) => onList(w, A, "friends", B),
    expected: false,
  },
  "a visit that puts a friend back on the list, and ending it": {
    before: async (w) => {
      await befriend(w);
      w.list(A, "sh.unset.space.friends").delete(B);
    },
    letIn: (graph) => graph.reconcile(A),
    shutOut: (graph) => graph.end(A, B, "friend"),
    holds: (w) => onList(w, A, "friends", B),
    expected: false,
  },
  "following again, and being taken off once more": {
    before: async ({ graph }) => {
      await graph.ask(B, A, "follow");
      await graph.removeFollower(A, B);
    },
    letIn: (graph) => graph.ask(B, A, "follow"),
    shutOut: (graph) => graph.removeFollower(A, B),
    holds: (w) => onList(w, A, "followers", B),
    expected: false,
  },
  "choosing someone, and taking them off": {
    before: () => Promise.resolve(),
    letIn: (graph) => graph.choose(A, B, true),
    shutOut: (graph) => graph.choose(A, B, false),
    holds: (w) => onList(w, A, "chosen", B),
    expected: false,
  },
};

for (const cut of [true, false])
  test.each(Object.entries(cases))(
    `%s: ${cut ? "after the lock was lost" : "waiting for the lock"}`,
    async (_name, { before, letIn, shutOut, holds, expected }) => {
      const wrong: number[] = [];
      // Before its first call nothing of the change has begun, so it would be what was asked for last.
      for (let at = 2; ; at += 1) {
        const w = world();
        await before(w);
        const hold = mutex();
        const other = cut ? w.graph : createGraph({ ...w.ports, serialize: (_did, work) => hold(work) });
        let shut: Promise<unknown> | undefined;
        const late = overtaken(w.ports, hold, at, cut, async () => {
          shut = shutOut(other);
          await (cut ? shut : Bun.sleep(0));
        });
        await letIn(late.graph);
        await shut;
        if (!late.reached()) {
          // Undisturbed it lets them in.
          expect(holds(w)).not.toEqual(expected);
          expect(at).toBeGreaterThan(5);
          break;
        }
        if (!Bun.deepEquals(holds(w), expected)) wrong.push(at);
      }
      expect(wrong).toEqual([]);
    },
  );
