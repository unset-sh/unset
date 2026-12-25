// Expired sessions, and grants nobody is signed in on. Better Auth deletes an expired row only when its token comes
// back, so each run deletes them all, with those no browser used in the hour it had for that (sign-in-attempts.ts
// `KEPT_S`), and clears a live session's sign-in address 30 days after the sign-in. All are local and come first, so a
// PDS that is away cannot hold them up.
// Then it ends grants no live session names, first those of the accounts whose sessions it deleted just now: with the
// last one their grant goes at once, however lately it was renewed. The others are those whose sign-out could not end the
// grant, or whose sign-in stopped between storing it and making the session. Such a grant can write to the member's repo
// for as long as their PDS honours it. `endIfLast` counts again under the account's lock, so a sign-in meanwhile keeps it.
import { and, eq, gt, lte, ne, or, sql } from "drizzle-orm";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import type { AuthDatabase } from "./database.ts";
import { createGrantChecks, type LiveGrants } from "./grant-checks.ts";
import { KEPT_S } from "./sign-in-attempts.ts";
import { session } from "@unset-sh/db/auth-schema";

/** How long a session keeps the address it signed in from. */
export const ADDRESS_KEPT_DAYS = 30;

/**
 * Grants without a session that end per run, so one run stays within its deadline. The rest wait for the next, those of
 * sessions deleted in this run too: from then on they are among the unused ones, an hour after they were last stored.
 */
const GRANTS_PER_RUN = 50;
/** How many of those are for the ones waiting longest, however many sessions ended just now. */
const WAITING_PER_RUN = 10;

/** Longer than a sign-in takes from storing its grant to making its session. */
const NO_SESSION_AFTER_S = 60 * 60;

export function createSessionSweep(
  database: AuthDatabase,
  grant: Pick<Grant, "endIfLast">,
  grants: LiveGrants,
  log: Logger,
) {
  const { db } = database;
  const live = sql`now()`;
  const checkGrants = createGrantChecks(grants, log);
  const signedIn = async (): Promise<ReadonlySet<string>> => {
    const rows = await db.selectDistinct({ did: session.did }).from(session).where(gt(session.expiresAt, live));
    return new Set(rows.map((row) => row.did));
  };
  /** Grants no live session names, the longest untried first. shortcut: reads every DID once a run; page it past ~100,000. */
  const unused = async (): Promise<string[]> => {
    const held = await grants.olderThan(NO_SESSION_AFTER_S);
    if (held.length === 0) return [];
    const inUse = await signedIn();
    return held.filter((did) => !inUse.has(did));
  };
  return async (options: { readonly signal?: AbortSignal } = {}): Promise<number> => {
    const signal = options.signal ?? AbortSignal.timeout(60_000);
    const neverUsed = and(
      eq(session.arrived, false),
      lte(session.createdAt, sql`now() - make_interval(secs => ${KEPT_S}::int)`),
    );
    const deleted = await db
      .delete(session)
      .where(or(lte(session.expiresAt, live), neverUsed))
      .returning({ did: session.did });
    const cleared = await db
      .update(session)
      .set({ ipAddress: "" })
      .where(
        and(
          lte(session.createdAt, sql`now() - make_interval(days => ${ADDRESS_KEPT_DAYS}::int)`),
          ne(session.ipAddress, ""),
        ),
      )
      .returning({ id: session.id });
    let ended = 0;
    const failed: unknown[] = [];
    const inUse = await signedIn();
    const lastGone = [...new Set(deleted.map((row) => row.did))].filter((did) => !inUse.has(did));
    const others = (await unused()).filter((did) => !lastGone.includes(did));
    const places = GRANTS_PER_RUN - Math.min(others.length, WAITING_PER_RUN);
    for (const stored of [...lastGone.slice(0, places), ...others].slice(0, GRANTS_PER_RUN)) {
      if (signal.aborted) break;
      const did = parseDid(stored);
      if (did === null) continue;
      const remaining = () => db.$count(session, and(eq(session.did, did), gt(session.expiresAt, live)));
      try {
        // Before the try, so one that keeps failing does not keep the ones after it from their turn.
        await grants.tried(did);
        await grant.endIfLast(did, remaining, signal);
        ended += 1;
      } catch (error) {
        failed.push(error); // still stored, so a later run finds it again
      }
    }
    let refused = 0;
    if (!signal.aborted) {
      const liveDids = await db.selectDistinct({ did: session.did }).from(session).where(gt(session.expiresAt, live));
      const members = liveDids.map((row) => parseDid(row.did)).filter((did): did is Did => did !== null);
      refused = await checkGrants(members, signal);
    }
    if (failed.length > 0) throw new AggregateError(failed, `${failed.length} grants not ended`);
    return ended + refused + deleted.length + cleared.length;
  };
}
