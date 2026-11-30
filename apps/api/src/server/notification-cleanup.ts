// Deletes notification rows older than the inbox's keep window. Same shape as the OAuth-state sweep: one
// idempotent statement, a short deadline, startup and hourly, and no row data in the log. The worker boundary is
// where other background work belongs; this stays here because the 30-day ceiling is part of the inbox and there
// is no worker process yet. The store still deletes by age when this process is down, on the next run.
import type { Logger } from "../shared/log/index.ts";

type Options = {
  readonly sweep: (options?: { readonly signal?: AbortSignal }) => Promise<number>;
  readonly log: Logger;
};

const QUERY_TIMEOUT_MS = 5_000;
const DRAIN_TIMEOUT_MS = 5_000;

export function startNotificationCleanup({ sweep, log }: Options): { stop(): Promise<void> } {
  const shutdown = new AbortController();
  let job: Bun.CronJob | undefined;
  let stopping: Promise<void> | undefined;

  const run = async (phase: "startup" | "scheduled") => {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), QUERY_TIMEOUT_MS);
    timer.unref();
    const signal = AbortSignal.any([shutdown.signal, deadline.signal]);
    const started = performance.now();
    try {
      const count = await sweep({ signal });
      log.info("notification.sweep_done", { phase, count, ms: Math.round(performance.now() - started) });
    } catch {
      log.warn("notification.sweep_failed", {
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
      log.warn("notification.sweep_failed", { phase: "startup", reason: "schedule" });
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
                log.warn("notification.sweep_failed", { phase: "shutdown", reason: "drain_timeout" });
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
