// The API's background jobs (libs/valkey/jobs.ts) on the queue Valkey. Only dev and test may run without one
// (config.ts); expired rows then stay until something else reads them.
import { createJobs } from "../libs/valkey/jobs.ts";
import type { Stores } from "./stores.ts";

export function wireJobs({ log, queueOptions }: Pick<Stores, "log" | "queueOptions">) {
  if (queueOptions !== undefined) return createJobs({ valkey: queueOptions, log });
  log.warn("jobs.off");
  return undefined;
}

export type JobsWiring = ReturnType<typeof wireJobs>;
