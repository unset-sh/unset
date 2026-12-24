// Who decides who may do what, and what the decision reads: Postgres, for every permission.
import type { AuthzFacts } from "../shared/authz/index.ts";
import { createPublicPages } from "../shared/authz/public-page.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import type { Logger } from "../shared/log/index.ts";

export function wireAuthz(log: Logger, pool: Pool) {
  const authorizer = createPostgresAuthorizer({ pool, log });
  return {
    authorizer,
    publicPages: createPublicPages({ authorizer, standings: createStandings(pool) }),
    facts: levelFacts(createProfileLevels(pool)),
  };
}

/** Recording a level, where the later read wins, and telling a caller whose level did not come to hold. */
export const levelFacts = (levels: ReturnType<typeof createProfileLevels>): AuthzFacts => ({
  readingNow: () => levels.readingNow(),
  async recordProfileVisibility(did, visibility, readAt) {
    await levels.record(did, visibility, readAt);
    if ((await levels.held(did))?.visibility !== visibility) throw new Error("profile level: a newer one is held");
  },
  newestRevision: (did) => levels.newestRevision(did),
  narrowProfileVisibility: (did, visibility) => levels.narrow(did, visibility),
  forgetMember: (did) => levels.forgetMember(did),
});
