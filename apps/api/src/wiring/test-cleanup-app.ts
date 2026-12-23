// One housekeeping sweep on a schedule (cleanup.ts), for cleanup.integration.test.ts: started in the test, or as its own
// process that the test can kill (APP holds the options).
import { createLogger } from "../shared/log/index.ts";
import type { ValkeyOptions } from "../libs/valkey/client.ts";
import { createJobs } from "../libs/valkey/jobs.ts";
import { startCleanup } from "./cleanup.ts";

export type CleanupAppOptions = {
  readonly valkey: ValkeyOptions;
  readonly prefix: string;
  readonly cron: string;
  /** Its scheduled passes never end by themselves. */
  readonly hangs?: boolean;
};

export function startCleanupApp(
  { valkey, prefix, cron, hangs = false }: CleanupAppOptions,
  write: (line: string) => void,
  sweep: () => Promise<number> = () => Promise.resolve(0),
) {
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write });
  const jobs = createJobs({ valkey, prefix, log, lockMs: 1_000, restoreEveryMs: 500 });
  let passes = 0;
  const cleanup = startCleanup({
    sweep: async () => {
      passes += 1;
      log.info("session.sweep_done", { phase: "begun", count: passes });
      if (hangs && passes > 1) await new Promise(() => undefined);
      return sweep();
    },
    log,
    events: { done: "notification.sweep_done", failed: "notification.sweep_failed" },
    timeoutMs: 60_000,
    job: { jobs, name: "cleanup", cron },
  });
  return { stop: () => Promise.all([cleanup.stop(), jobs.stop()]) };
}

if (import.meta.main)
  startCleanupApp(JSON.parse(process.env.APP ?? "") as CleanupAppOptions, (line) => process.stdout.write(line));
