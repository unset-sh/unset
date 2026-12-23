// Expired sessions. Better Auth deletes an expired row only when its token comes back, so a member who stops visiting
// keeps their rows, and with them the AT Protocol grant those rows ride on (migration 0006), which can write to their
// repo for as long as the PDS honours its refresh token. Each run ends the grant of every DID whose sessions have all
// expired, through the same `endIfLast` a last sign-out uses (it recounts under the account's lock, so a sign-in that
// lands meanwhile keeps its grant), then deletes the expired rows of DIDs that still have a live session. A DID whose
// grant is not ended yet (past the per-run cap, or a run cut short) keeps its rows, so a later run still finds it. Each run
// takes its share by chance, so those whose server never answers cannot keep the others waiting.
// A grant no session names is ended the same way: a refused sign-in whose cleanup failed, or a process that stopped
// between storing the grant and making the session, leaves one that no sign-out would ever reach.
// A live session's sign-in address is cleared 30 days after the sign-in.
import { and, eq, exists, gt, lte, ne, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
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

/** `rows` in an order of chance. */
const shuffled = <T>(rows: readonly T[]): T[] =>
  rows
    .map((row) => ({ row, at: Math.random() }))
    .toSorted((a, b) => a.at - b.at)
    .map(({ row }) => row);

export function createSessionSweep(
  database: AuthDatabase,
  grant: Pick<Grant, "endIfLast">,
  grants: LiveGrants,
  log: Logger,
) {
  const { db } = database;
  const live = sql`now()`;
  const checkGrants = createGrantChecks(grants, log);
  /** Grants that no session, live or expired, names. shortcut: reads every DID once a run; page it past ~100,000. */
  const unnamed = async (): Promise<{ did: string }[]> => {
    const grantsHeld = await grants.olderThan(NO_SESSION_AFTER_S);
    if (grantsHeld.length === 0) return [];
    const named = new Set((await db.selectDistinct({ did: session.did }).from(session)).map((row) => row.did));
    return grantsHeld.filter((did) => !named.has(did)).map((did) => ({ did }));
  };
  return async (options: { readonly signal?: AbortSignal } = {}): Promise<number> => {
    const signal = options.signal ?? AbortSignal.timeout(60_000);
    const other = alias(session, "other");
    const stale = await db
      .select({ did: session.did })
      .from(session)
      .where(
        notExists(
          db
            .select({ one: sql`1` })
            .from(other)
            .where(and(eq(other.did, session.did), gt(other.expiresAt, live))),
        ),
      )
      .groupBy(session.did)
      .orderBy(sql`random()`)
      .limit(GRANTS_PER_RUN);
    let ended = 0;
    const failed: unknown[] = [];
    for (const row of shuffled([...stale, ...(await unnamed())]).slice(0, GRANTS_PER_RUN)) {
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
      refused = await checkGrants(members, signal);
    }
    const withLive = alias(session, "live");
    const deleted = await db
      .delete(session)
      .where(
        and(
          lte(session.expiresAt, live),
          exists(
            db
              .select({ one: sql`1` })
              .from(withLive)
              .where(and(eq(withLive.did, session.did), gt(withLive.expiresAt, live))),
          ),
        ),
      )
      .returning({ id: session.id });
    const cleared = await db
      .update(session)
      .set({ ipAddress: "" })
      .where(and(lte(session.createdAt, sql`now() - ${ADDRESS_KEPT}::interval`), ne(session.ipAddress, "")))
      .returning({ id: session.id });
    if (failed.length > 0) throw new AggregateError(failed, `${failed.length} grants not ended`);
    return ended + refused + deleted.length + cleared.length;
  };
}
