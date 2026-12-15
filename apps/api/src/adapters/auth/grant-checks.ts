// The daily check of each live session's grant with its PDS. A PDS that does not answer is asked again after a day,
// then two, four, up to a week, so unreachable servers never fill a run's places, and one run's checks stop after a
// fixed time so the rest of the sweep still runs. The waits live in memory: a restart asks every PDS again once.
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { GrantCheck } from "../atproto/pds/pds-call.ts";

const CHECK_AFTER_S = 24 * 60 * 60;
const CHECKS_PER_RUN = 50;
const RUN_BUDGET_MS = 20_000;
const FIRST_WAIT_MS = 24 * 60 * 60 * 1000;
const LONGEST_WAIT_MS = 7 * FIRST_WAIT_MS;

export type LiveGrants = {
  readonly notRefreshedSince: (dids: readonly Did[], olderThanS: number, limit: number) => Promise<readonly string[]>;
  readonly check: (did: Did, signal: AbortSignal) => Promise<GrantCheck>;
};

type Wait = { readonly failures: number; readonly until: number };

export function createGrantChecks(
  grants: LiveGrants,
  log: Logger,
  options: { readonly now?: () => number; readonly budgetMs?: number } = {},
) {
  const now = options.now ?? Date.now;
  const waits = new Map<Did, Wait>();
  /** Checks the grants of `members` that are due; the number the PDS refused. */
  return async (members: readonly Did[], signal: AbortSignal): Promise<number> => {
    const live = new Set(members);
    for (const did of waits.keys()) if (!live.has(did)) waits.delete(did);
    const started = now();
    const askable = members.filter((did) => (waits.get(did)?.until ?? 0) <= started);
    const due = await grants.notRefreshedSince(askable, CHECK_AFTER_S, CHECKS_PER_RUN);
    const run = AbortSignal.any([signal, AbortSignal.timeout(options.budgetMs ?? RUN_BUDGET_MS)]);
    let refused = 0;
    for (const row of due) {
      if (run.aborted) break;
      const did = parseDid(row);
      if (did === null) continue;
      const outcome = await grants.check(did, run);
      if (outcome === "live" || outcome === "auth_dead") waits.delete(did);
      if (outcome === "live") continue;
      if (outcome === "auth_dead") {
        refused += 1;
        log.info("session.grant_check", { reason: outcome });
        continue;
      }
      if (run.aborted) break;
      const failures = (waits.get(did)?.failures ?? 0) + 1;
      waits.set(did, { failures, until: now() + Math.min(FIRST_WAIT_MS * 2 ** (failures - 1), LONGEST_WAIT_MS) });
      log.warn("session.grant_check", { reason: outcome });
    }
    return refused;
  };
}
