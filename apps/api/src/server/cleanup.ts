// The API's housekeeping sweeps (expired OAuth state, old notifications, expired sessions): each one idempotent job, a
// short deadline, at startup and hourly, and no row data in the log. The worker boundary is where other background
// work belongs; these stay here because there is no worker process yet. Each store enforces its own expiry when this
// process is down, and the next run catches up.
import type { LogEvent, Logger } from "../shared/log/index.ts";

type Options = {
  readonly sweep: (options?: { readonly signal?: AbortSignal }) => Promise<number>;
  readonly log: Logger;
  /** The log events a run writes when it is done and when it fails. */
  readonly events: { readonly done: LogEvent; readonly failed: LogEvent };
  /** How long one run may take. */
  readonly timeoutMs?: number;
};

const DRAIN_TIMEOUT_MS = 5_000;

export function startCleanup({ sweep, log, events, timeoutMs = 5_000 }: Options): { stop(): Promise<void> } {
  const shutdown = new AbortController();
  let job: Bun.CronJob | undefined;
  let stopping: Promise<void> | undefined;

  const run = async (phase: "startup" | "scheduled") => {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    timer.unref();
    const signal = AbortSignal.any([shutdown.signal, deadline.signal]);
    const started = performance.now();
    try {
      const count = await sweep({ signal });
      log.info(events.done, { phase, count, ms: Math.round(performance.now() - started) });
    } catch {
      // No exception text: a database error can contain row data. The next hourly run retries normally.
      log.warn(events.failed, {
        phase,
        reason: shutdown.signal.aborted ? "shutdown" : deadline.signal.aborted ? "timeout" : "database",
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
      // Bun 1.4.5 docs/runtime/cron: the returned promise must settle before the next firing is scheduled.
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
