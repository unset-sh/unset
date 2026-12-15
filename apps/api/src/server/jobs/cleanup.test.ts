import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createLogger } from "../../shared/log/index.ts";
import { startCleanup } from "./cleanup.ts";

const EVENTS = { done: "oauth.state_sweep_done", failed: "oauth.state_sweep_failed" } as const;
const startOAuthStateCleanup = (options: Omit<Parameters<typeof startCleanup>[0], "events">) =>
  startCleanup({ ...options, events: EVENTS });

const nativeCron = Bun.cron;
const jobs: Bun.CronJob[] = [];
afterEach(() => {
  for (const job of jobs.splice(0)) job.stop();
});

function capture() {
  const records: Record<string, unknown>[] = [];
  const log = createLogger({
    service: "backend",
    commit: "a".repeat(40),
    env: "test",
    write: (line) => records.push(JSON.parse(line) as Record<string, unknown>),
  });
  return { log, records };
}

/** Capture our callback while retaining Bun's real cron handle; no test waits for an hour boundary. */
function schedule() {
  let fire: (() => unknown) | undefined;
  let stopped = false;
  const spy = spyOn(Bun, "cron").mockImplementation(((
    expression: string,
    handler: (this: Bun.CronJob) => unknown,
    options?: Bun.CronOptions,
  ) => {
    expect(expression).toBe("@hourly");
    expect(options).toEqual({ tz: "UTC" });
    const job = nativeCron(expression, handler, options);
    jobs.push(job);
    const stop = job.stop.bind(job);
    spyOn(job, "stop").mockImplementation(() => {
      stopped = true;
      return stop();
    });
    fire = () => handler.call(job);
    return job;
  }) as typeof Bun.cron);
  return { spy, fire: () => fire?.(), registered: () => fire !== undefined, stopped: () => stopped };
}

describe("OAuth state housekeeping", () => {
  test("the native housekeeping schedule does not hold a process open", async () => {
    const code = `
      import { startCleanup } from ${JSON.stringify(new URL("./cleanup.ts", import.meta.url).href)};
      const log = {info:()=>{},warn:()=>{},error:()=>{},logError:()=>{}};
      startCleanup({sweep:async()=>0,log,events:{done:"a",failed:"b"}});
    `;
    const child = Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe" });
    const timeout = setTimeout(() => child.kill(), 2_000);
    try {
      expect(await child.exited).toBe(0);
      expect(await new Response(child.stderr).text()).toBe("");
    } finally {
      clearTimeout(timeout);
      child.kill();
    }
  });

  test("startup finishes before scheduling and the scheduled callback awaits deletion", async () => {
    const { log, records } = capture();
    const scheduled = schedule();
    const first = Promise.withResolvers<number>();
    const next = Promise.withResolvers<number>();
    let runs = 0;
    const cleanup = startOAuthStateCleanup({ log, sweep: () => (++runs === 1 ? first.promise : next.promise) });
    try {
      expect(runs).toBe(1);
      expect(scheduled.registered()).toBe(false);
      first.resolve(3);
      await Bun.sleep(0);
      expect(scheduled.registered()).toBe(true);
      let settled = false;
      const firing = Promise.resolve(scheduled.fire()).then(() => {
        settled = true;
      });
      await Bun.sleep(0);
      expect(runs).toBe(2);
      expect(settled).toBe(false);
      next.resolve(2);
      await firing;
      expect(records).toEqual([
        expect.objectContaining({
          event: "oauth.state_sweep_done",
          phase: "startup",
          count: 3,
          ms: expect.any(Number) as number,
        }) as Record<string, unknown>,
        expect.objectContaining({
          event: "oauth.state_sweep_done",
          phase: "scheduled",
          count: 2,
          ms: expect.any(Number) as number,
        }) as Record<string, unknown>,
      ]);
      await cleanup.stop();
      expect(scheduled.stopped()).toBe(true);
      await scheduled.fire();
      expect(runs).toBe(2);
    } finally {
      first.resolve(0);
      next.resolve(0);
      await cleanup.stop();
      scheduled.spy.mockRestore();
    }
  });

  test("startup failure is contained and a later sweep succeeds without logging row data", async () => {
    const { log, records } = capture();
    const scheduled = schedule();
    let runs = 0;
    const cleanup = startOAuthStateCleanup({
      log,
      sweep: async () => {
        if (++runs === 1) throw new Error("sealed-row-do-not-log");
        return 4;
      },
    });
    try {
      await Bun.sleep(0);
      expect(scheduled.registered()).toBe(true);
      await scheduled.fire();
      expect(records[0]).toMatchObject({ event: "oauth.state_sweep_failed", phase: "startup", reason: "database" });
      expect(records[1]).toMatchObject({ event: "oauth.state_sweep_done", phase: "scheduled", count: 4 });
      expect(JSON.stringify(records)).not.toContain("sealed-row-do-not-log");
    } finally {
      await cleanup.stop();
      scheduled.spy.mockRestore();
    }
  });

  test("shutdown cancels startup, drains it once, and prevents registration", async () => {
    const { log } = capture();
    const scheduled = schedule();
    let signal: AbortSignal | undefined;
    let finished = false;
    const cleanup = startOAuthStateCleanup({
      log,
      sweep: async (options) => {
        signal = options?.signal;
        if (!signal) throw new Error("cleanup did not supply a signal");
        const current = signal;
        await new Promise<void>((resolve) =>
          current.addEventListener(
            "abort",
            () => {
              resolve();
            },
            { once: true },
          ),
        );
        finished = true;
        throw new Error("cancelled");
      },
    });
    try {
      const one = cleanup.stop();
      const two = cleanup.stop();
      expect(signal?.aborted).toBe(true);
      await Promise.all([one, two]);
      expect(finished).toBe(true);
      expect(scheduled.registered()).toBe(false);
    } finally {
      await cleanup.stop();
      scheduled.spy.mockRestore();
    }
  });

  test("the query deadline cancels stalled work and still allows the next scheduled run", async () => {
    const { log, records } = capture();
    const scheduled = schedule();
    const ended = Promise.withResolvers<void>();
    const cleanup = startOAuthStateCleanup({
      log,
      sweep: ({ signal } = {}) =>
        new Promise<number>((_resolve, reject) => {
          if (!signal) throw new Error("cleanup did not supply a signal");
          signal.addEventListener(
            "abort",
            () => {
              reject(new Error("deadline"));
              ended.resolve();
            },
            { once: true },
          );
        }),
    });
    try {
      await ended.promise;
      await Bun.sleep(0);
      expect(records[0]).toMatchObject({ event: "oauth.state_sweep_failed", reason: "timeout" });
      expect(scheduled.registered()).toBe(true);
    } finally {
      await cleanup.stop();
      scheduled.spy.mockRestore();
    }
  }, 8_000);

  test("shutdown has a finite drain when a dependency ignores cancellation", async () => {
    const { log, records } = capture();
    const scheduled = schedule();
    const stuck = Promise.withResolvers<number>();
    const cleanup = startOAuthStateCleanup({ log, sweep: () => stuck.promise });
    try {
      await cleanup.stop();
      expect(records).toContainEqual(
        expect.objectContaining({ event: "oauth.state_sweep_failed", reason: "drain_timeout" }) as Record<
          string,
          unknown
        >,
      );
      stuck.reject(new Error("late-sealed-error"));
      await Bun.sleep(0);
      expect(scheduled.registered()).toBe(false);
      expect(JSON.stringify(records)).not.toContain("late-sealed-error");
    } finally {
      stuck.resolve(0);
      await cleanup.stop();
      scheduled.spy.mockRestore();
    }
  }, 8_000);
});
