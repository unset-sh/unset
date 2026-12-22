// Who decides who may do what, and where the facts go. OpenFGA decides unless AUTHZ_MODE says otherwise; what it and
// Postgres decide from is recorded in both whatever the mode, so either can take over from the other.
import type { BackendConfig } from "../config.ts";
import { type ComparisonReport, compareAuthorizers } from "../domains/authz/comparison.ts";
import { type AuthzFacts, type Authorizer, ownProfile, principalOf } from "../domains/authz/index.ts";
import type { Did } from "../domains/identity/index.ts";
import { createPublicPages } from "../domains/authz/public-page.ts";
import { createAuthz } from "../libs/openfga/create.ts";
import {
  createPostgresAuthorizer,
  createProfileLevels,
  createStandings,
  ERASED,
  type HeldLevel,
} from "../libs/postgres/authorizer.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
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
  const levels = createProfileLevels(pool);
  const authorizer: Authorizer = comparing ?? (config.AUTHZ_MODE === "postgres" ? postgres : authz.authorizer);
  return {
    authz,
    authorizer,
    publicPages: createPublicPages({ authorizer, standings: createStandings(pool), recorded: authz.authorizer }),
    facts: recordInBoth(levels, authz.facts, createPageChanges(pool)),
    /** For the graph worker, inside a change it took from the queue, which stays there until the worker is done. */
    queued: {
      facts: recordInBoth(levels, authz.facts),
      repair: repairLevel(levels, authz.facts, authz.authorizer),
    },
    pluginProjection: authz.plugins,
    /** Reports the last counts of a comparison, once the requests are done. */
    finishComparison: async () => comparing?.finish(),
  };
}

export type AuthzWiring = ReturnType<typeof wireAuthz>;
type Levels = ReturnType<typeof createProfileLevels>;
type OpenFgaFacts = ReturnType<typeof createAuthz>["facts"];

/** A newer level can arrive while one is written, not often enough for a third time in a row. */
const SETTLE_ROUNDS = 3;

/**
 * Brings OpenFGA to the level Postgres holds, and answers with it. OpenFGA has no order of its own: a slower writer can
 * put an older level over a newer one. So what is written is always what Postgres holds, and it is read again after:
 * whoever wrote last then finds what they missed and writes that. An erased member's level, and one that is not
 * verified, is the owner's alone, which leaves no tuple of it; their ownership is not touched, since a sign-in records it just before the erasure ends.
 */
async function settleLevel(
  levels: Levels,
  facts: Pick<OpenFgaFacts, "recordProfileVisibility">,
  did: Did,
): Promise<HeldLevel | null> {
  let held = await levels.held(did);
  for (let round = 0; round < SETTLE_ROUNDS && held !== null; round++) {
    await facts.recordProfileVisibility(did, held.visibility);
    const after = await levels.held(did);
    if (after?.visibility === held.visibility && after.from === held.from) return held;
    held = after;
  }
  if (held === null) return null;
  throw new Error("profile level: still changing");
}

/**
 * For a queued change (server/jobs/page-sync.ts), before its page is read: settles a level narrower than the one
 * OpenFGA holds, and says whether the member is erased. Never a wider one: a process of a version that knows only
 * OpenFGA narrows a page there and leaves Postgres as it was, so only reading the page can show that it is open.
 */
export const repairLevel = (levels: Levels, facts: OpenFgaFacts, openFga: Authorizer) => {
  const narrowing: Pick<OpenFgaFacts, "recordProfileVisibility"> = {
    async recordProfileVisibility(did, visibility) {
      if (visibility === "public") return;
      if (visibility === "signed-in") {
        const visitor = await openFga.may(principalOf(null), "read", ownProfile(did));
        if (visitor === "deny") return;
        if (visitor !== "allow") throw new Error("profile level: OpenFGA did not answer");
      }
      await facts.recordProfileVisibility(did, visibility);
    },
  };
  return async (did: Did): Promise<"level" | "erased"> =>
    (await settleLevel(levels, narrowing, did))?.from === ERASED ? "erased" : "level";
};

/**
 * Who owns a profile or account needs no recording in Postgres. A level goes there first, where the later read wins, and
 * from there to OpenFGA. Before either, `changes` queues the page, and only a level that reached both takes it back: a
 * store that fails or a process that dies in between leaves the graph worker to finish it. Without `changes` the caller
 * holds a queued change already.
 */
export const recordInBoth = (
  levels: Levels,
  facts: OpenFgaFacts,
  changes?: Pick<ReturnType<typeof createPageChanges>, "ahead" | "finished">,
): AuthzFacts => ({
  recordProfileOwner: (did) => facts.recordProfileOwner(did),
  recordAccountOwner: (did) => facts.recordAccountOwner(did),
  readingNow: () => levels.readingNow(),
  async recordProfileVisibility(did, visibility, readAt) {
    const queued = await changes?.ahead(did);
    await levels.record(did, visibility, readAt);
    const held = await settleLevel(levels, facts, did);
    // Left queued when this fails: the worker finds nothing to do.
    if (queued !== undefined) await changes?.finished(queued).catch(() => undefined);
    if (held?.visibility !== visibility) throw new Error("profile level: a newer one is held");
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
