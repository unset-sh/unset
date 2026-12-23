// Expired sessions, and grants nobody is signed in on. Better Auth deletes an expired row only when its token comes
// back, so each run deletes them all, and clears a live session's sign-in address 30 days after the sign-in. Both are
// local and come first, so a PDS that is away cannot hold them up.
// Then it ends grants no live session names: the browsers of that account expired, a sign-out could not end the grant,
// or a sign-in stopped between storing it and making the session. Such a grant can write to the member's repo for as
// long as their PDS honours it. `endIfLast` counts again under the account's lock, so a sign-in meanwhile keeps it.
import { and, eq, gt, lte, ne, sql } from "drizzle-orm";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import type { AuthDatabase } from "./database.ts";
import { createGrantChecks, type LiveGrants } from "./grant-checks.ts";
import { session } from "@unset-sh/db/auth-schema";

/** How long a session keeps the address it signed in from. */
const ADDRESS_KEPT = "30 days";

/** Grants ended per run; the rest wait for the next run, so one run stays within its deadline. */
const GRANTS_PER_RUN = 50;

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
  /** The last DID a run tried, so grants that keep failing do not keep the ones after them from their turn. */
  let last = "";
  /** Grants no live session names. shortcut: reads every DID once a run; page it past ~100,000. */
  const unused = async (): Promise<string[]> => {
    const held = await grants.olderThan(NO_SESSION_AFTER_S);
    if (held.length === 0) return [];
    const rows = await db.selectDistinct({ did: session.did }).from(session).where(gt(session.expiresAt, live));
    const inUse = new Set(rows.map((row) => row.did));
    const due = held.filter((did) => !inUse.has(did)).sort();
    const next = due.findIndex((did) => did > last);
    return next < 0 ? due : [...due.slice(next), ...due.slice(0, next)];
  };
  return async (options: { readonly signal?: AbortSignal } = {}): Promise<number> => {
    const signal = options.signal ?? AbortSignal.timeout(60_000);
    const deleted = await db.delete(session).where(lte(session.expiresAt, live)).returning({ id: session.id });
    const cleared = await db
      .update(session)
      .set({ ipAddress: "" })
      .where(and(lte(session.createdAt, sql`now() - ${ADDRESS_KEPT}::interval`), ne(session.ipAddress, "")))
      .returning({ id: session.id });
    let ended = 0;
    const failed: unknown[] = [];
    for (const stored of (await unused()).slice(0, GRANTS_PER_RUN)) {
      if (signal.aborted) break;
      last = stored;
      const did = parseDid(stored);
      if (did === null) continue;
      const remaining = () => db.$count(session, and(eq(session.did, did), gt(session.expiresAt, live)));
      try {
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
