// With friendships in the records other apps read switched off, nothing may differ from before they existed: one story,
// its calls and what is stored after each step, against what the code before them did (fixtures/before-portable.json,
// recorded by this file at 51e3f53d7 with RECORD_BEFORE_PORTABLE). A later change to what a step does records it anew.
import { expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { type GraphPorts } from "./graph.ts";
import { A, B, C, createGraph, inboxOf, requestShown, world } from "./test-world.ts";

const FIXTURE = new URL("./fixtures/before-portable.json", import.meta.url);
const FRIEND_REQUEST = "sh.unset.graph.friendRequest";

type Calls = Record<string, (...args: unknown[]) => unknown>;
/** `port`, with each call noted. Side by side calls have no order, so a step's are sorted. */
const noted = <T extends object>(name: string, port: T, calls: string[]): T =>
  new Proxy(port, {
    get: (target, method: string) => {
      const call = (target as Calls)[method];
      if (typeof call !== "function") return call;
      return (...args: unknown[]) => {
        // What a listing may still take is an object that is counted down.
        const said = args.filter(
          (arg) => typeof arg !== "object" || Array.isArray(arg) || (arg !== null && "$type" in arg),
        );
        calls.push(`${name}.${method} ${JSON.stringify(said)}`);
        return call.apply(target, args);
      };
    },
  });

async function story() {
  const w = world(true);
  const calls: string[] = [];
  const ports: GraphPorts = {
    ...w.ports,
    own: noted("own", w.ports.own, calls),
    foreign: noted("foreign", w.ports.foreign, calls),
    members: noted("members", w.ports.members, calls),
    reader: noted("reader", w.ports.reader, calls),
  };
  const graph = createGraph(ports);
  // The page was read before, so what it shows is none of the step's calls.
  const answer = async (me: Did, other: Did, approved: boolean) =>
    graph.answer(me, other, approved, await requestShown(w.ports, me, other));
  const steps: { step: string; answer: unknown; calls: string[]; stored: Record<string, unknown> }[] = [];
  const rows = () => ({ ...Object.fromEntries(w.own), ...Object.fromEntries(w.spaces), told: [...w.told] });
  const step = async (name: string, run: () => Promise<unknown>) => {
    calls.length = 0;
    const before: Record<string, unknown> = structuredClone(rows());
    const answer = (await run()) ?? null;
    const after: Record<string, unknown> = structuredClone(rows());
    // The rows this step changed; one it deleted is null.
    const stored = Object.fromEntries(
      [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((at) => !Bun.deepEquals(before[at], after[at]))
        .map((at) => [at, after[at] ?? null]),
    );
    steps.push(structuredClone({ step: name, answer, calls: calls.toSorted(), stored }));
  };
  const visits = async (...who: Did[]) => {
    for (const did of who) await step(`${did} is visited`, () => graph.reconcile(did));
  };
  /** A request from before requests had an id. */
  const nameless = (from: Did, to: Did, createdAt: string) =>
    w.spaces.set(`${inboxOf(to)} ${from} ${FRIEND_REQUEST} self`, { $type: FRIEND_REQUEST, subject: to, createdAt });

  await step("A asks B", () => graph.ask(A, B, "friend"));
  await visits(B);
  await step("B accepts", () => answer(B, A, true));
  await visits(A, B, A);
  await step("A ends it", () => graph.end(A, B, "friend"));
  await visits(B, A);
  await step("A asks B again", () => graph.ask(A, B, "friend"));
  await step("B asks A as well", () => graph.ask(B, A, "friend"));
  await visits(A, B);
  await step("B declines", () => answer(B, A, false));
  await visits(A, B);
  nameless(C, B, "2026-12-01T00:00:00Z");
  await step("B reads a request without an id", () => graph.inbox(B));
  await step("B declines it", () => answer(B, C, false));
  await visits(B);
  nameless(C, A, "2026-12-01T00:00:00Z");
  await step("A blocks C", () => graph.block(A, C));
  await step("A lifts it, with that request there", () => graph.unblock(A, C));
  await visits(A);
  nameless(C, A, "2026-12-02T00:30:00Z");
  await step("A reads one dated ahead", () => graph.inbox(A));
  await visits(A);
  return steps;
}

test("a story of asking, answering, ending and blocking makes the calls and leaves the records it did before", async () => {
  const told = await story();
  if (Bun.env.RECORD_BEFORE_PORTABLE !== undefined) {
    await Bun.write(FIXTURE, `${JSON.stringify(told, null, 2)}\n`);
    throw new Error("recorded anew: read the difference, then run without RECORD_BEFORE_PORTABLE");
  }
  const before = (await Bun.file(FIXTURE).json()) as typeof told;
  expect(told.map(({ step }) => step)).toEqual(before.map(({ step }) => step));
  for (const [at, each] of told.entries()) expect(each).toEqual(before[at] as typeof each);
});
