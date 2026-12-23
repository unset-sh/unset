// The runner's run slots against a stand-in for workerd: one plugin holds at most MAX_PER_PLUGIN of the MAX_RUNS
// slots, so it cannot starve another plugin, and a slot frees when its run ends.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import { LIMITS } from "@unset-sh/plugin-contract";
import { MAX_PER_PLUGIN, MAX_RUNS, MAX_WAITING_PER_PLUGIN, PLACE_WAIT_MS } from "./places.ts";
import { FINISH_MS, runnerServer } from "./server.ts";
import type { WorkerdRunner, WorkerdRunRequest } from "./workerd.ts";

const A = "a".repeat(64);
const PLUGINS = Array.from({ length: 4 }, (_, index) => String(index + 1).repeat(64));
/** How long a run waits for a place here. */
const PLACE_WAIT = 200;
const held: (() => void)[] = [];
let server: ReturnType<typeof Bun.serve>;

const stand: WorkerdRunner = {
  run: (request: WorkerdRunRequest) =>
    request.backend === "hold"
      ? new Promise<RunOutcome>((resolve) => held.push(() => resolve({ ok: true, value: null })))
      : request.backend === "reject"
        ? Promise.reject(new Error("runner broke"))
        : Promise.resolve({ ok: true, value: "done" }),
  takesRuns: () => true,
  finish: () => Promise.resolve(),
  close: () => Promise.resolve(),
};

beforeAll(() => {
  server = Bun.serve({ port: 0, ...runnerServer(stand, undefined, PLACE_WAIT) });
});
afterAll(async () => {
  for (const release of held.splice(0)) release();
  await server?.stop(true);
});

/** Opens a run; resolves once it is sent, with its outcome still to come. */
const send = (plugin: string, module: string) => {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/run`);
  const outcome = new Promise<unknown>((resolve) => {
    ws.onmessage = (event) => resolve((JSON.parse(String(event.data)) as { outcome: unknown }).outcome);
  });
  return new Promise<{ outcome: Promise<unknown>; ws: WebSocket }>((resolve) => {
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "run", plugin, module, input: null }));
      resolve({ outcome, ws });
    };
  });
};
const outcomeOf = async (plugin: string, module: string) => (await send(plugin, module)).outcome;

const settle = async (count: number) => {
  while (held.length < count) await Bun.sleep(5);
};

test("a third run of one plugin waits, then answers unavailable, while another plugin still runs", async () => {
  const holding = await Promise.all(Array.from({ length: MAX_PER_PLUGIN }, () => send(A, "hold")));
  await settle(MAX_PER_PLUGIN);
  expect(await outcomeOf(A, "hold")).toEqual({ ok: false, error: "unavailable" });
  expect(await outcomeOf(PLUGINS[0] ?? "", "quick")).toEqual({
    ok: true,
    value: "done",
  });
  for (const release of held.splice(0)) release();
  await Promise.all(holding.map(({ outcome }) => outcome));
  expect(await outcomeOf(A, "quick")).toEqual({ ok: true, value: "done" });
});

test("past MAX_RUNS across plugins a run waits, then answers unavailable, and a slot frees when a run ends", async () => {
  const holding = await Promise.all(
    Array.from({ length: MAX_RUNS }, (_, index) => send(PLUGINS[index % PLUGINS.length] ?? "", "hold")),
  );
  await settle(MAX_RUNS);
  expect(await outcomeOf(A, "quick")).toEqual({ ok: false, error: "unavailable" });
  held.shift()?.();
  await holding[0]?.outcome;
  expect(await outcomeOf(A, "quick")).toEqual({ ok: true, value: "done" });
  for (const release of held.splice(0)) release();
  await Promise.all(holding.map(({ outcome }) => outcome));
});

test("a run that rejects is reported as failed, closes its socket and frees its slot", async () => {
  const reasons: string[] = [];
  const own = Bun.serve({
    port: 0,
    ...runnerServer(stand, ({ reason }) => reasons.push(reason)),
  });
  try {
    for (let index = 0; index <= MAX_PER_PLUGIN; index += 1) {
      const ws = new WebSocket(`ws://127.0.0.1:${own.port}/run`);
      const closed = new Promise<void>((resolve) => (ws.onclose = () => resolve()));
      ws.onopen = () => ws.send(JSON.stringify({ type: "run", plugin: A, module: "reject", input: null }));
      await closed;
    }
    expect(reasons).toEqual(Array.from({ length: MAX_PER_PLUGIN + 1 }, () => "failed"));
  } finally {
    await own.stop(true);
  }
});

test("a member's own runs never fill a plugin's places", () => {
  expect(LIMITS.runsAtOnce).toBeLessThan(MAX_PER_PLUGIN);
});

test("runs that wait take the places in the order they came, and one that hung up takes none", async () => {
  const holding = await Promise.all(Array.from({ length: MAX_PER_PLUGIN }, () => send(A, "hold")));
  await settle(MAX_PER_PLUGIN);
  const order: string[] = [];
  const gone = await send(A, "hold");
  const first = (await send(A, "quick")).outcome.then(() => order.push("first"));
  const second = (await send(A, "quick")).outcome.then(() => order.push("second"));
  gone.ws.close();
  await Bun.sleep(20);
  held.shift()?.();
  await Promise.all([first, second]);
  expect(order).toEqual(["first", "second"]);
  // The place of the run that hung up was never taken: one run is still held.
  expect(held).toHaveLength(MAX_PER_PLUGIN - 1);
  for (const release of held.splice(0)) release();
  await Promise.all(holding.map(({ outcome }) => outcome));
});

test("a plugin with too many runs waiting is refused at once, and another plugin's still wait", async () => {
  const holding = await Promise.all(
    Array.from({ length: MAX_RUNS }, (_, index) => send(index % 2 === 0 ? A : (PLUGINS[0] ?? ""), "hold")),
  );
  await settle(MAX_RUNS);
  const waiting = await Promise.all(Array.from({ length: MAX_WAITING_PER_PLUGIN }, () => send(A, "quick")));
  const asked = performance.now();
  expect(await outcomeOf(A, "quick")).toEqual({ ok: false, error: "unavailable" });
  expect(performance.now() - asked).toBeLessThan(PLACE_WAIT / 2);
  const other = await send(PLUGINS[1] ?? "", "quick");
  for (const release of held.splice(0)) release();
  const outcomes = await Promise.all([...holding, ...waiting, other].map(({ outcome }) => outcome));
  expect(outcomes.every((outcome) => (outcome as RunOutcome).ok)).toBe(true);
});

test("a run that waited for a place still has all of its time before the API gives it up", () => {
  // RUN_GRACE_MS in apps/api/src/modules/plugins/broker.ts, which this package does not import.
  expect(PLACE_WAIT_MS).toBeLessThan(5_000);
});

test("a runner that stops waits for longer than a run may take", () => {
  expect(FINISH_MS).toBeGreaterThan(LIMITS.runMs);
});
