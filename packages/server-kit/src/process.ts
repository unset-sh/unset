// How every service process ends: an unhandled error is logged before the process exits 1, and SIGTERM or SIGINT
// runs the service's own stop within a grace period. A second signal during the stop exits 1 at once.
import type { Logger } from "./logger.ts";

export type ProcessLog = Pick<Logger<"process.stopping" | "process.stop_failed", never>, "info" | "error" | "logError">;

/** Stops the service: resolves when everything is closed, or with 1 when something had to be cut short. */
export type Stop = () => unknown;

/** Within Docker's ten seconds between SIGTERM and SIGKILL. */
const GRACE_MS = 9_000;

export type ProcessOptions = {
  /** How long `stop` may take before the process exits 1 anyway; nine seconds by default. */
  readonly graceMs?: number;
  /** How the process ends; `process.exit` outside tests. */
  readonly exit?: (code: number) => void;
};

const SIGNALS = ["SIGTERM", "SIGINT"] as const;

/** Runs `stop` within `graceMs`: 0 when it finished cleanly, 1 when it failed, timed out or reported a cut. */
async function stopWithin(log: ProcessLog, stop: Stop, graceMs: number): Promise<0 | 1> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), graceMs);
  });
  try {
    const outcome = await Promise.race([
      Promise.resolve()
        .then(stop)
        .then(
          (value) => (value === 1 ? ("cut" as const) : ("done" as const)),
          (error: unknown) => {
            log.logError(error);
            return "failed" as const;
          },
        ),
      timeout,
    ]);
    if (outcome === "timeout") log.error("process.stop_failed", { reason: "timeout" });
    return outcome === "done" ? 0 : 1;
  } finally {
    clearTimeout(timer);
  }
}

/** Installs the process's handlers for unhandled errors and stop signals. Call it once, from the entry point. */
export function onProcessEvents(log: ProcessLog, stop: Stop, options: ProcessOptions = {}): void {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let stopping: Promise<void> | undefined;
  let failed = false;

  const begin = (reason: string) => {
    log.info("process.stopping", { reason });
    stopping = stopWithin(log, stop, options.graceMs ?? GRACE_MS).then((code) => exit(failed ? 1 : code));
  };

  process.on("unhandledRejection", (error: unknown) => {
    log.logError(error);
    failed = true;
    if (stopping === undefined) begin("unhandled_rejection");
  });
  process.on("uncaughtException", (error: unknown) => {
    log.logError(error);
    exit(1);
  });
  for (const signal of SIGNALS)
    process.on(signal, () => {
      if (stopping !== undefined) return exit(1);
      begin(signal.toLowerCase());
    });
}
