// Best-effort work that a caller does not wait on or deliberately passes over still leaves a line when it fails.
import type { LogEvent, Logger } from "./logger.ts";

const kindOf = (error: unknown) => (error instanceof Error ? error.name : typeof error);

/** A `.catch` handler that logs the failure as `event`, by the error's class name only. */
export const warnOf =
  (log: Pick<Logger, "warn">, event: LogEvent) =>
  (error: unknown): undefined => {
    log.warn(event, { kind: kindOf(error) });
    return undefined;
  };

/** `fn`, with each failure logged as `event` before it is passed on, for a port whose caller passes over failures. */
export const warnOnFailure =
  <A extends unknown[], R>(log: Pick<Logger, "warn">, event: LogEvent, fn: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    try {
      return await fn(...args);
    } catch (error) {
      log.warn(event, { kind: kindOf(error) });
      throw error;
    }
  };
