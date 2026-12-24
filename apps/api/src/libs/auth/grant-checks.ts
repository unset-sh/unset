// The daily check of each live session's grant with its PDS. A PDS that does not answer within five seconds is left
// out for a day, so unreachable servers never fill a run's places, and one run's checks stop after a fixed time so the
// rest of the sweep still runs. The waits live in each replica's memory: a restart asks every PDS again, the ones
// longest without a check first.
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { GrantCheck } from "../atproto/pds/pds-call.ts";

const CHECK_AFTER_S = 24 * 60 * 60;
const CHECKS_PER_RUN = 50;
const RUN_BUDGET_MS = 20_000;
const CHECK_TIMEOUT_MS = 5_000;
const WAIT_MS = 24 * 60 * 60 * 1000;

export type LiveGrants = {
  readonly notRefreshedSince: (dids: readonly Did[], olderThanS: number, limit: number) => Promise<readonly string[]>;
  /** The accounts whose grant was last stored more than `ageS` seconds ago, with a session or without, longest untried first. */
  readonly olderThan: (ageS: number) => Promise<readonly string[]>;
  /** Notes a try on `did`'s grant, which puts it behind the others. */
  readonly tried: (did: Did) => Promise<void>;
  readonly check: (did: Did, signal: AbortSignal) => Promise<GrantCheck>;
};

export function createGrantChecks(
  grants: Pick<LiveGrants, "notRefreshedSince" | "tried" | "check">,
  log: Logger,
  options: { readonly now?: () => number; readonly budgetMs?: number; readonly checkTimeoutMs?: number } = {},
) {
  const now = options.now ?? Date.now;
  const waits = new Map<Did, number>();
  /** Checks the grants of `members` that are due; the number the PDS refused. */
  return async (members: readonly Did[], signal: AbortSignal): Promise<number> => {
    const live = new Set(members);
    for (const did of waits.keys()) if (!live.has(did)) waits.delete(did);
    const started = now();
    const askable = members.filter((did) => (waits.get(did) ?? 0) <= started);
    const due = await grants.notRefreshedSince(askable, CHECK_AFTER_S, CHECKS_PER_RUN);
    const run = AbortSignal.any([signal, AbortSignal.timeout(options.budgetMs ?? RUN_BUDGET_MS)]);
    let refused = 0;
    for (const row of due) {
      if (run.aborted) break;
      const did = parseDid(row);
      if (did === null) continue;
      await grants.tried(did);
      const outcome = await grants.check(
        did,
        AbortSignal.any([run, AbortSignal.timeout(options.checkTimeoutMs ?? CHECK_TIMEOUT_MS)]),
      );
      waits.delete(did);
      if (outcome === "live") continue;
      if (outcome === "auth_dead") {
        refused += 1;
        log.info("session.grant_check", { reason: outcome });
        continue;
      }
      if (run.aborted) break;
      if (outcome === "unavailable" || outcome === "old_format") waits.set(did, now() + WAIT_MS);
      log.warn("session.grant_check", { reason: outcome });
    }
    return refused;
  };
}
