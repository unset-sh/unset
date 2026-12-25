// Readiness: the API can serve when both Postgres logins answer; every permission is decided there too. Neither Valkey
// has to: pages are served without them. Only a queue Valkey that answers and is too old to count makes the API not
// ready (libs/valkey/create.ts).
import { within } from "../../../utils/within.ts";

/** Less than the 3 s the image's HEALTHCHECK waits for the whole answer. */
const ANSWER_WITHIN_MS = 2_000;

/**
 * How long callers join a check that is under way. Postgres ends a statement at 2 s (packages/db roles.ts), but Bun has
 * no limit for the wait for a free connection, nor for an answer the network lost: such a check may never end.
 */
const JOINED_FOR_MS = 10_000;

/** Whether the API can serve now; never throws. */
export type Ready = () => Promise<boolean>;

/** `stop` makes every answer from then on no, also to those who are waiting for one. */
export type Readiness = { readonly ready: Ready; readonly stop: () => void; readonly stopping: () => boolean };

type Probes = {
  readonly db: { readonly ready: () => Promise<boolean> };
  readonly authDatabase: { readonly ready: () => Promise<boolean> };
  readonly valkey: { readonly ready: () => Promise<boolean> };
};

/** `check`, run once for all who ask while it runs. No result is kept: the next to ask runs it anew. */
function joined(check: () => Promise<boolean>, forMs: number): () => Promise<boolean> {
  let running: { readonly since: number; readonly result: Promise<boolean> } | undefined;
  return () => {
    if (running !== undefined && performance.now() - running.since < forMs) return running.result;
    const result = Promise.try(check).finally(() => {
      if (running?.result === result) running = undefined;
    });
    running = { since: performance.now(), result };
    return result;
  };
}

/** Ready when every one says so in time; one that is down, throws or stalls makes this false, never an exception. */
export function createReadiness(probes: Probes, withinMs = ANSWER_WITHIN_MS, joinedForMs = JOINED_FOR_MS): Readiness {
  const checks = [probes.db, probes.authDatabase, probes.valkey].map(({ ready }) => joined(ready, joinedForMs));
  let stopped = false;
  return {
    ready: async () => {
      if (stopped) return false;
      const all = Promise.all(checks.map((check) => check())).then((answers) => answers.every(Boolean));
      return (await within(all, withinMs, false).catch(() => false)) && !stopped;
    },
    stop: () => void (stopped = true),
    stopping: () => stopped,
  };
}
