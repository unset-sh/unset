// Who decides who may do what, and where the facts go. OpenFGA decides unless AUTHZ_MODE says otherwise; what it and
// Postgres decide from is recorded in both whatever the mode, so either can take over from the other.
import type { BackendConfig } from "../config.ts";
import { type ComparisonReport, compareAuthorizers } from "../domains/authz/comparison.ts";
import type { AuthzFacts, Authorizer } from "../domains/authz/index.ts";
import { createPublicPages } from "../domains/authz/public-page.ts";
import { createAuthz } from "../libs/openfga/create.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import type { Logger } from "../shared/log/index.ts";

type AuthzConfig = Parameters<typeof createAuthz>[0] & Pick<BackendConfig, "AUTHZ_MODE">;

export function wireAuthz(config: AuthzConfig, log: Logger, pool: Pool) {
  const authz = createAuthz(config, log);
  const postgres = createPostgresAuthorizer({ pool, log });
  const comparing =
    config.AUTHZ_MODE === "compare"
      ? compareAuthorizers(authz.authorizer, postgres.answer, reportComparison(log))
      : undefined;
  const authorizer: Authorizer = comparing ?? (config.AUTHZ_MODE === "postgres" ? postgres : authz.authorizer);
  return {
    authz,
    authorizer,
    publicPages: createPublicPages({ authorizer, standings: createStandings(pool), recorded: authz.authorizer }),
    facts: recordInBoth(createProfileLevels(pool), authz.facts),
    pluginProjection: authz.plugins,
    /** Reports the last counts of a comparison, once the requests are done. */
    finishComparison: async () => comparing?.finish(),
  };
}

/**
 * Who owns a profile or account needs no recording in Postgres. A level is recorded there first, which refuses one from
 * before the member's erasure; when either write fails the whole one does, and the caller tries again. An erasure can
 * still end between the two writes, so a level it overtook is taken back from OpenFGA. The caller holds the page's lock
 * (domains/page/page-lease.ts), so no newer level is taken back with it.
 */
export const recordInBoth = (
  levels: ReturnType<typeof createProfileLevels>,
  facts: ReturnType<typeof createAuthz>["facts"],
): AuthzFacts => ({
  recordProfileOwner: (did) => facts.recordProfileOwner(did),
  recordAccountOwner: (did) => facts.recordAccountOwner(did),
  readingNow: () => levels.readingNow(),
  async recordProfileVisibility(did, visibility, readAt) {
    await levels.recordProfileVisibility(did, visibility, readAt);
    await facts.recordProfileVisibility(did, visibility);
    if (await levels.stillStands(did, readAt)) return;
    await facts.recordProfileVisibility(did, "owner-only");
    throw new Error("profile level: the member was erased since it was read");
  },
  async forgetMember(did) {
    await levels.forgetMember(did);
    await facts.forgetMember(did);
  },
});

/** Counts only: the action as `kind`, and the two answers, OpenFGA's first, as `reason`. */
export const reportComparison = (log: Logger): ComparisonReport => ({
  counts({ compared, skipped, unverified, differences }) {
    log.info("authz.compared", { count: compared });
    if (skipped > 0) log.info("authz.compare_skipped", { count: skipped });
    if (unverified > 0) log.info("authz.compare_unverified", { count: unverified });
    for (const { action, decided, other, count } of differences)
      log.warn("authz.differs", { kind: action, reason: `${decided}_${other}`, count });
  },
  wider: (action) => log.error("authz.wider", { kind: action }),
});
