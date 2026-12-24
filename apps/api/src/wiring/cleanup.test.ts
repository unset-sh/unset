// A housekeeping sweep's pass at startup, which needs no queue: what it logs, its deadline and the shutdown. Its
// schedule is in cleanup.integration.test.ts.
import { expect, test } from "bun:test";
import { createLogger } from "../shared/log/index.ts";
import type { Jobs } from "../libs/valkey/jobs.ts";
import { startCleanup } from "./cleanup.ts";

type Sweep = Parameters<typeof startCleanup>[0]["sweep"];

function startSweep(sweep: Sweep, timeoutMs?: number) {
  const records: Record<string, unknown>[] = [];
  const log = createLogger({
    service: "backend",
    commit: "a".repeat(40),
    env: "test",
    write: (line) => records.push(JSON.parse(line) as Record<string, unknown>),
  });
  const scheduled: string[] = [];
  const jobs: Jobs = {
    start: ({ name }) => {
      scheduled.push(name);
      return { enqueue: async () => undefined };
    },
    exhausted: async () => 0,
    stopWork: async () => undefined,
    stop: async () => undefined,
  };
  const cleanup = startCleanup({
    sweep,
    log,
    events: { done: "notification.sweep_done", failed: "notification.sweep_failed" },
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    job: { jobs, name: "cleanup", cron: "0 * * * *" },
  });
  return { ...cleanup, records, scheduled };
}
/** Ends when it is told to stop, and not before. */
const untilStopped: Sweep = ({ signal } = {}) =>
  new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
  });

test("a pass logs how many rows it deleted, and the next ones are scheduled after it", async () => {
  const cleanup = startSweep(async () => 3);
  await Bun.sleep(0);
  expect(cleanup.records).toMatchObject([{ event: "notification.sweep_done", phase: "startup", count: 3 }]);
  expect(cleanup.scheduled).toEqual(["cleanup"]);
  await cleanup.stop();
});

test("a pass that fails is logged without what the error says", async () => {
  const cleanup = startSweep(async () => {
    throw new Error("sealed-row-do-not-log");
  });
  await Bun.sleep(0);
  expect(cleanup.records).toMatchObject([{ event: "notification.sweep_failed", phase: "startup", reason: "database" }]);
  expect(JSON.stringify(cleanup.records)).not.toContain("sealed-row-do-not-log");
  await cleanup.stop();
});

test("a pass past its deadline is told to stop", async () => {
  const cleanup = startSweep(untilStopped, 20);
  while (cleanup.records.length === 0) await Bun.sleep(5);
  expect(cleanup.records).toMatchObject([{ event: "notification.sweep_failed", reason: "timeout" }]);
  await cleanup.stop();
});

test("a shutdown tells the pass to stop, waits for its end and schedules no other", async () => {
  let ended = false;
  const cleanup = startSweep((options) =>
    untilStopped(options).finally(() => {
      ended = true;
    }),
  );
  await Promise.all([cleanup.stop(), cleanup.stop()]);
  expect(ended).toBe(true);
  expect(cleanup.scheduled).toEqual([]);
  expect(cleanup.records).toMatchObject([{ event: "notification.sweep_failed", reason: "shutdown" }]);
});

test("a shutdown waits no longer than five seconds for a pass that does not stop", async () => {
  const stuck = Promise.withResolvers<number>();
  const cleanup = startSweep(() => stuck.promise);
  await cleanup.stop();
  expect(cleanup.records).toMatchObject([{ event: "notification.sweep_failed", reason: "drain_timeout" }]);
  stuck.reject(new Error("late-sealed-error"));
  await Bun.sleep(0);
  expect(JSON.stringify(cleanup.records)).not.toContain("late-sealed-error");
}, 8_000);
