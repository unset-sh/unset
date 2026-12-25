// Letting someone in is several steps, and another copy of the API may shut them out between any two of them, or while one
// is under way. Each case is run three times for every call the change makes. Just before that call the other copy is asked
// to shut them out: once this one has lost its lock, so the other does all of it at once, and once it has not, so the other
// waits. The third time this one's write has left already and lands after all of that. What was asked for last holds,
// wherever that falls; a list, whose server takes a late write, may need the visit that is due by then.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { type GraphPorts } from "./graph.ts";
import { A, B, createGraph, world } from "./test-world.ts";

type World = ReturnType<typeof world>;
type Graph = World["graph"];

const FOLLOW = "sh.unset.graph.follow";
const FRIEND = "sh.unset.graph.friend";
const BLOCK = "sh.unset.graph.block";
const WRITES = ["create", "put", "remove", "refuseLate", "add", "bar", "ensure"];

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

/** Just before the call; the same with the lock gone; or with the lock gone while the call's own write is on its way. */
type When = "waiting" | "cut" | "late";

/**
 * `ports`, whose members' own records refuse what left before another write or `refuseLate` landed there, as the fence has
 * a space do (libs/atproto/pds/space-repo.ts `createPrivateRecords`). `leaving` runs once a write has left, before it lands.
 */
function fenced(own: GraphPorts["own"], ends: Map<Did, number>, leaving: () => Promise<void>): GraphPorts["own"] {
  const landing = async <T>(did: Did, land: () => Promise<T>) => {
    const before = ends.get(did);
    await leaving();
    if (ends.get(did) !== before) return { ok: false as const, failure: "pds_unreachable" as const };
    ends.set(did, (before ?? 0) + 1);
    return land();
  };
  return {
    ...own,
    put: (did, ...rest) => landing(did, () => own.put(did, ...rest)),
    remove: (did, ...rest) => landing(did, () => own.remove(did, ...rest)),
    refuseLate: (did) => landing(did, () => own.refuseLate(did)),
  };
}

/** A copy of the API over `ports`. `then` runs at its call number `at`, `when` says how. */
function overtaken(
  ports: GraphPorts,
  { hold, ends }: { hold: Hold; ends: Map<Did, number> },
  at: number,
  when: When,
  then: () => Promise<unknown>,
) {
  let calls = 0;
  /** What the call that is late has still to do once its write has left. */
  let left: (() => Promise<unknown>) | undefined;
  const leaving = async () => {
    const run = left;
    left = undefined;
    await run?.();
  };
  /** Visits asked for in case this copy is cut off, and not taken back. */
  const due = new Set<object>();
  let turn = { held: false };
  const step = async (writes: boolean) => {
    calls += 1;
    if (calls !== at) return;
    const overtake = () => {
      if (when !== "waiting") turn.held = false;
      return then();
    };
    if (when === "late" && writes && turn.held) left = overtake;
    else await overtake();
  };
  const through = <T extends object>(port: T): T =>
    Object.fromEntries(
      Object.entries(port).map(([name, call]) => [
        name,
        async (...args: unknown[]) => {
          await step(WRITES.includes(name));
          // As the write lease of the wiring: no write leaves once the lock is gone (libs/atproto/pds/write-check.ts).
          if (WRITES.includes(name) && !turn.held) return { ok: false, failure: "pds_unreachable" };
          if (port !== own) await leaving();
          return (call as (...given: unknown[]) => unknown)(...args);
        },
      ]),
    ) as T;
  const own = fenced(ports.own, ends, leaving);
  const graph = createGraph({
    ...ports,
    own: through(own),
    foreign: through(ports.foreign),
    members: through(ports.members),
    reader: through(ports.reader),
    ended: through(ports.ended),
    ...(ports.published === undefined ? {} : { published: through(ports.published) }),
    chat: async (me, other, on) => {
      await step(false);
      return (on || turn.held) && ports.chat?.(me, other, on) !== undefined;
    },
    ahead: () => {
      const asked = {};
      due.add(asked);
      return Promise.resolve(() => Promise.resolve(void due.delete(asked)));
    },
    serialize: (_did, work) =>
      hold(() => {
        turn = { held: true };
        return work();
      }),
  });
  return { graph, reached: () => calls >= at, isDue: () => due.size > 0 };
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

const friends = (w: World) => ({
  listed: onList(w, A, "friends", B),
  accepted: (w.own.get(`${A} ${FRIEND} ${B}`) as { state?: string } | undefined)?.state === "accepted",
});
const NO_FRIENDS = { listed: false, accepted: false };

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
    letIn: (graph) => graph.answer(A, B, true, "id:k0"),
    shutOut: (graph) => graph.block(A, B),
    holds: (w) => onList(w, A, "friends", B),
    expected: false,
  },
  "accepting a friend, and ending it": {
    before: ({ graph }) => graph.ask(B, A, "friend"),
    letIn: (graph) => graph.answer(A, B, true, "id:k0"),
    shutOut: (graph) => graph.end(A, B, "friend"),
    holds: friends,
    expected: NO_FRIENDS,
  },
  "a visit that finishes a friendship, and ending it": {
    before: async ({ graph }) => {
      await graph.ask(A, B, "friend");
      await graph.answer(B, A, true);
    },
    letIn: (graph) => graph.reconcile(A),
    shutOut: (graph) => graph.end(A, B, "friend"),
    holds: friends,
    expected: NO_FRIENDS,
  },
  "a visit that puts a friend back on the list, and ending it": {
    before: async (w) => {
      await befriend(w);
      w.list(A, "sh.unset.space.friends").delete(B);
    },
    letIn: (graph) => graph.reconcile(A),
    shutOut: (graph) => graph.end(A, B, "friend"),
    holds: friends,
    expected: NO_FRIENDS,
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
  "following again, and ending that": {
    before: async ({ graph }) => {
      await graph.ask(A, B, "follow");
      await graph.end(A, B, "follow");
    },
    letIn: (graph) => graph.ask(A, B, "follow"),
    shutOut: (graph) => graph.end(A, B, "follow"),
    holds: (w) => ({ follows: w.own.has(`${A} ${FOLLOW} ${B}`), listed: onList(w, B, "followers", A) }),
    expected: { follows: false, listed: false },
  },
  "choosing someone, and taking them off": {
    before: () => Promise.resolve(),
    letIn: (graph) => graph.choose(A, B, true),
    shutOut: (graph) => graph.choose(A, B, false),
    holds: (w) => onList(w, A, "chosen", B),
    expected: false,
  },
};

/** Whether someone looks at what this copy left: a visit it asked for, or a list someone was being put on. */
const lookedAfter = async (w: World, isDue: () => boolean) =>
  isDue() || (await Promise.all([A, B].map((did) => w.ports.ended.admissions(did)))).flat().length > 0;

for (const [when, how] of [
  ["cut", "after the lock was lost"],
  ["waiting", "waiting for the lock"],
  ["late", "while a write is on its way"],
] as const)
  describe.each([
    ["", false],
    [", with the records other apps read", true],
  ] as const)(`${how}%s`, (_which, portable) => {
    test.each(Object.entries(cases))("%s", async (_name, { before, letIn, shutOut, holds, expected }) => {
      const wrong: number[] = [];
      // Before its first call nothing of the change has begun, so it would be what was asked for last.
      for (let at = 2; ; at += 1) {
        const w = world(true, portable);
        await before(w);
        const [hold, ends] = [mutex(), new Map<Did, number>()];
        const other = createGraph({
          ...w.ports,
          own: fenced(w.ports.own, ends, () => Promise.resolve()),
          ...(when === "waiting" ? { serialize: (_did, work) => hold(work) } : {}),
        });
        let shut: Promise<unknown> | undefined;
        const late = overtaken(w.ports, { hold, ends }, at, when, async () => {
          shut = shutOut(other);
          await (when === "waiting" ? Bun.sleep(0) : shut);
        });
        await letIn(late.graph);
        // A follow is answered before its notice is sent, which reads on; what comes in then must end before it is judged.
        await Bun.sleep(0);
        await shut;
        if (!late.reached()) {
          // Undisturbed it lets them in.
          expect(holds(w)).not.toEqual(expected);
          expect(at).toBeGreaterThan(5);
          break;
        }
        const visits = async () => {
          for (const did of [A, B]) await other.reconcile(did);
        };
        if (when === "late" && (await lookedAfter(w, late.isDue))) await visits();
        const held = Bun.deepEquals(holds(w), expected);
        // Nor does a later visit find anything left to go on with.
        await visits();
        if (!held || !Bun.deepEquals(holds(w), expected)) wrong.push(at);
      }
      expect(wrong).toEqual([]);
    });
  });
