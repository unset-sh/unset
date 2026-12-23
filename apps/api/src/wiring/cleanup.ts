// The API's housekeeping sweeps (old notifications, expired sessions, old evidence packages): each one idempotent, with
// a short deadline and no row data in the log. A pass runs at startup, whether or not the queue can be reached, then on
// the schedule of a BullMQ job (libs/valkey/jobs.ts), so one copy of the API at a time does the scheduled ones. A sweep
// given no job is on an hourly timer of its own. Each store enforces its own expiry when this process is down, and the
// next pass catches up.
import type { Jobs } from "../libs/valkey/jobs.ts";
import type { LogEvent, Logger } from "../shared/log/index.ts";

type Options = {
  readonly sweep: (options?: { readonly signal?: AbortSignal }) => Promise<number>;
  readonly log: Logger;
  /** The log events a run writes when it is done and when it fails. */
  readonly events: { readonly done: LogEvent; readonly failed: LogEvent };
  /** How long one run may take. */
  readonly timeoutMs?: number;
  /** The job its scheduled passes are: `cron` is in UTC. Without `jobs` (dev and test only) startup's is the only one. */
  readonly job?: { readonly jobs: Jobs | undefined; readonly name: string; readonly cron: string };
};

const DRAIN_TIMEOUT_MS = 5_000;

export function startCleanup({ sweep, log, events, timeoutMs = 5_000, job: scheduled }: Options): {
  stop(): Promise<void>;
} {
  const shutdown = new AbortController();
  let job: Bun.CronJob | undefined;
  let stopping: Promise<void> | undefined;

  const run = async (phase: "startup" | "scheduled", lost?: AbortSignal) => {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    timer.unref();
    const signal = AbortSignal.any([shutdown.signal, deadline.signal, ...(lost === undefined ? [] : [lost])]);
    const started = performance.now();
    try {
      const count = await sweep({ signal });
      log.info(events.done, { phase, count, ms: Math.round(performance.now() - started) });
    } catch {
      // No exception text: a database error can contain row data. The next pass retries normally.
      log.warn(events.failed, {
        phase,
        reason: shutdown.signal.aborted
          ? "shutdown"
          : deadline.signal.aborted
            ? "timeout"
            : lost?.aborted
              ? "lost"
              : "database",
        ms: Math.round(performance.now() - started),
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let active = run("startup");
  void active
    .then(() => {
      if (shutdown.signal.aborted) return;
      if (scheduled !== undefined) {
        const { jobs, name, cron } = scheduled;
        // A pass that failed is not tried again at once: it is logged, and the next one finds the same rows.
        const pass = (_id: string, lost: AbortSignal) => (active = run("scheduled", lost));
        jobs?.start({ name, sweeps: [{ id: "all", cron }], timeoutMs: timeoutMs + DRAIN_TIMEOUT_MS, run: pass });
        return;
      }
      // Bun.cron schedules the next firing only after the returned promise settles.
      // Register only after startup settles, so that attempt cannot overlap the scheduled one either.
      job = Bun.cron(
        "@hourly",
        () => {
          if (shutdown.signal.aborted) return;
          active = run("scheduled");
          return active;
        },
        { tz: "UTC" },
      ).unref();
    })
    .catch(() => {
      log.warn(events.failed, { phase: "startup", reason: "schedule" });
    });

  return {
    stop() {
      if (stopping) return stopping;
      shutdown.abort();
      job?.stop();
      stopping = (async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            active,
            new Promise<void>((resolve) => {
              timer = setTimeout(() => {
                log.warn(events.failed, { phase: "shutdown", reason: "drain_timeout" });
                resolve();
              }, DRAIN_TIMEOUT_MS);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      })();
      return stopping;
    },
  };
}
