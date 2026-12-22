// Who decides who may do what, and where the facts go. OpenFGA decides unless AUTHZ_MODE says otherwise; what it and
// Postgres decide from is recorded in both whatever the mode, so either can take over from the other.
import type { BackendConfig } from "../config.ts";
import { compareAuthorizers, type ComparisonReport } from "../domains/authz/comparison.ts";
import type { AuthzFacts, Authorizer } from "../domains/authz/index.ts";
import { createAuthz } from "../libs/openfga/create.ts";
import { createPostgresAuthorizer, createProfileLevels } from "../libs/postgres/authorizer.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import type { Logger } from "../shared/log/index.ts";

type AuthzConfig = Parameters<typeof createAuthz>[0] & Pick<BackendConfig, "AUTHZ_MODE">;

export function wireAuthz(config: AuthzConfig, log: Logger, pool: Pool) {
  const authz = createAuthz(config, log);
  const postgres = createPostgresAuthorizer({ pool, log });
  const authorizers: Record<AuthzConfig["AUTHZ_MODE"], () => Authorizer> = {
    openfga: () => authz.authorizer,
    compare: () => compareAuthorizers(authz.authorizer, postgres, reportComparison(log)),
    postgres: () => postgres,
  };
  return {
    authz,
    authorizer: authorizers[config.AUTHZ_MODE](),
    facts: recordInBoth(createProfileLevels(pool), authz.facts),
    pluginProjection: authz.plugins,
  };
}

/**
 * Who owns a profile or account needs no recording in Postgres. A level is recorded there first; when either write
 * fails the whole one does, and the caller tries again.
 */
export const recordInBoth = (
  levels: Pick<AuthzFacts, "recordProfileVisibility" | "forgetMember">,
  facts: AuthzFacts,
): AuthzFacts => ({
  recordProfileOwner: (did) => facts.recordProfileOwner(did),
  recordAccountOwner: (did) => facts.recordAccountOwner(did),
  async recordProfileVisibility(did, visibility) {
    await levels.recordProfileVisibility(did, visibility);
    await facts.recordProfileVisibility(did, visibility);
  },
  async forgetMember(did) {
    await levels.forgetMember(did);
    await facts.forgetMember(did);
  },
});

/** Counts only: the action as `kind`, and the two answers, OpenFGA's first, as `reason`. */
export const reportComparison =
  (log: Logger) =>
  ({ compared, skipped, differences }: ComparisonReport): void => {
    log.info("authz.compared", { count: compared });
    if (skipped > 0) log.info("authz.compare_skipped", { count: skipped });
    for (const { action, decided, other, count } of differences)
      log.warn("authz.differs", { kind: action, reason: `${decided}_${other}`, count });
  };
