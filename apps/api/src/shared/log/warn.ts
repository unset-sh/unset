// Best-effort work that a caller does not wait on or deliberately passes over still leaves a line when it fails.
import { AsyncLocalStorage } from "node:async_hooks";
import type { LogEvent, LogFields, Logger } from "./logger.ts";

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

const COUNTED_MS = 60_000;

/**
 * A `warn` for what can fail many times a second: the first line of a kind (its event and fields) is written at once,
 * and those that follow become one line a minute with their `count`, until a minute passes without any. What is counted
 * when the process ends is lost. For fields of few values only, as each kind is remembered for its minute.
 */
export function warnSparingly(log: Pick<Logger, "warn">): Logger["warn"] {
  const more = new Map<string, number>();
  // A count belongs to no one request, so its line must not name the one the first line came from.
  const outside = AsyncLocalStorage.snapshot();
  const countFor = (kind: string, event: LogEvent, fields: LogFields) => {
    more.set(kind, 0);
    const minute = setTimeout(() => {
      const count = more.get(kind);
      if (!count) return void more.delete(kind);
      log.warn(event, { ...fields, count });
      countFor(kind, event, fields);
    }, COUNTED_MS);
    minute.unref();
  };
  return (event, fields = {}) => {
    const kind = JSON.stringify([event, fields]);
    const count = more.get(kind);
    if (count !== undefined) return void more.set(kind, count + 1);
    log.warn(event, fields);
    outside(countFor, kind, event, fields);
  };
}
