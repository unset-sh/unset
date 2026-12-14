// Expired sessions. Better Auth deletes an expired row only when its token comes back, so a member who stops visiting
// keeps their rows, and with them the AT Protocol grant those rows ride on (migration 0006), which can write to their
// repo for as long as the PDS honours its refresh token. Each run ends the grant of every DID whose sessions have all
// expired, through the same `endIfLast` a last sign-out uses (it recounts under the account's lock, so a sign-in that
// lands meanwhile keeps its grant), then deletes the expired rows of DIDs that still have a live session. A DID whose
// grant is not ended yet (past the per-run cap, or a run cut short) keeps its rows, so the next run still finds it.
// A live session's sign-in address is cleared 30 days after the sign-in.
import { and, eq, exists, gt, lte, ne, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import type { GrantCheck } from "../atproto/pds/pds-call.ts";
import type { AuthDatabase } from "./database.ts";
import { session } from "./schema.ts";

/** How long a session keeps the address it signed in from. */
const ADDRESS_KEPT = "30 days";

/** Grants ended per run; the rest wait for the next run, so one run stays within its deadline. */
const GRANTS_PER_RUN = 50;

const GRANT_CHECK_AFTER_S = 24 * 60 * 60;
const GRANT_CHECKS_PER_RUN = 50;

export type LiveGrants = {
  readonly notRefreshedSince: (dids: readonly Did[], olderThanS: number, limit: number) => Promise<readonly string[]>;
  readonly check: (did: Did, signal: AbortSignal) => Promise<GrantCheck>;
};

export function createSessionSweep(
  database: AuthDatabase,
  grant: Pick<Grant, "endIfLast">,
  grants: LiveGrants,
  log: Logger,
) {
  const { db } = database;
  const live = sql`now()`;
  return async (options: { readonly signal?: AbortSignal } = {}): Promise<number> => {
    const signal = options.signal ?? AbortSignal.timeout(60_000);
    const other = alias(session, "other");
    const stale = await db
      .selectDistinct({ did: session.did })
      .from(session)
      .where(
        notExists(
          db
            .select({ one: sql`1` })
            .from(other)
            .where(and(eq(other.did, session.did), gt(other.expiresAt, live))),
        ),
      )
      .limit(GRANTS_PER_RUN);
    let ended = 0;
    const failed: unknown[] = [];
    for (const row of stale) {
      if (signal.aborted) break;
      const did = parseDid(row.did);
      if (did === null) continue;
      const remaining = () => db.$count(session, and(eq(session.did, did), gt(session.expiresAt, live)));
      try {
        await grant.endIfLast(did, remaining, signal);
        ended += 1;
      } catch (error) {
        failed.push(error); // its rows stay, so the next run finds it again
      }
    }
    let refused = 0;
    if (!signal.aborted) {
      const liveDids = await db.selectDistinct({ did: session.did }).from(session).where(gt(session.expiresAt, live));
      const members = liveDids.map((row) => parseDid(row.did)).filter((did): did is Did => did !== null);
      const due = await grants.notRefreshedSince(members, GRANT_CHECK_AFTER_S, GRANT_CHECKS_PER_RUN);
      for (const row of due) {
        if (signal.aborted) break;
        const did = parseDid(row);
        if (did === null) continue;
        const outcome = await grants.check(did, signal);
        if (outcome === "live") continue;
        if (outcome === "auth_dead") {
          refused += 1;
          log.info("session.grant_check", { reason: outcome });
        } else {
          log.warn("session.grant_check", { reason: outcome });
        }
      }
    }
    const withLive = alias(session, "live");
    const deleted = await db.delete(session).where(
      and(
        lte(session.expiresAt, live),
        exists(
          db
            .select({ one: sql`1` })
            .from(withLive)
            .where(and(eq(withLive.did, session.did), gt(withLive.expiresAt, live))),
        ),
      ),
    );
    const cleared = await db
      .update(session)
      .set({ ipAddress: "" })
      .where(and(lte(session.createdAt, sql`now() - ${ADDRESS_KEPT}::interval`), ne(session.ipAddress, "")));
    if (failed.length > 0) throw new AggregateError(failed, `${failed.length} grants not ended`);
    return ended + refused + (deleted.rowCount ?? 0) + (cleared.rowCount ?? 0);
  };
}
