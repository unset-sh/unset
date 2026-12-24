// The pages something must still be done for, in appview.page_change as `backend`: one row per page, written before or
// with the change that needs it and deleted only by the try that finished it. The queue only says when to look
// (modules/page/page-job.ts). A try is counted before it starts and leaves the row due again, so a process that dies has
// failed like any other. Every ask and every try gives the row a new version; the indexer and the API of the release
// before this one move only `due_at`, so that is compared too. Times are Postgres's.
// Raw SQL where one statement works out times or reads the row as it was.
import { createDb } from "@unset-sh/db";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { appviewPageChange } from "@unset-sh/db/schema";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../shared/documents/visibility.ts";
import type { Pool } from "./pool.ts";

/** One try at a page. `tries` counts it, and `owedSeconds` is how long the page has been owed its work. */
export type PageChange = {
  readonly did: Did;
  readonly tries: number;
  readonly owedSeconds: number;
  readonly version: string;
  readonly dueAt: string;
};

/** How long a page nobody can read keeps its level: long enough for a PDS that is down for hours to come back. */
export const UNREAD = "1 day";

/** The wait after a try, from its start: doubled from 30 seconds to 64 minutes. */
const DOUBLINGS = 7;
/** A day of tries (24.5 hours). An unread page is closed by then, so a PDS that never comes back is asked less often. */
const DAY_TRIES = 30;
/** The longest wait of a page with only pictures left is a day doubled this often, 32 days. */
const RARE_DOUBLINGS = 5;

/** Tries after which a page still queued needs someone to look at it. It is never let go. */
export const STUCK_TRIES = 8;

export type PageChanges = ReturnType<typeof createPageChanges>;

export function createPageChanges(pool: Pool) {
  const db = createDb(pool);
  return {
    /**
     * The pages whose time has come, the longest waiting first. One whose member's erasure has begun and not ended waits:
     * they may still sign in and stay.
     */
    due: async (limit: number): Promise<readonly Did[]> => {
      const rows = await db.execute<{ did: string }>(sql`
        SELECT did FROM appview.page_change c
         WHERE due_at <= now() AND NOT EXISTS (SELECT 1 FROM app.erasure_pending e WHERE e.did = c.did)
         ORDER BY due_at LIMIT ${limit}`);
      return rows.flatMap(({ did }) => parseDid(did) ?? []);
    },
    /** Counts a try at `did` and says when the next one is, unless it is not due. */
    begin: async (did: Did): Promise<PageChange | null> => {
      const [row] = await db.execute<Omit<PageChange, "did">>(sql`
        UPDATE appview.page_change
        SET attempts = attempts + 1, version = pg_catalog.gen_random_uuid(),
          -- One that waited for a sign-in until now was owed nothing. One asked for again since has been owed something.
          owed_since = CASE WHEN sign_in_awaited = due_at THEN now() ELSE owed_since END, sign_in_awaited = NULL,
          due_at = now() + CASE WHEN attempts + 1 >= ${DAY_TRIES}::int THEN interval '6 hours'
            ELSE interval '30 seconds' * power(2, least(attempts, ${DOUBLINGS}::int)) END
        WHERE did = ${did} AND due_at <= now()
          AND NOT EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${did})
        RETURNING attempts AS tries, version,
          extract(epoch FROM now() - owed_since)::int AS "owedSeconds", due_at::text AS "dueAt"`);
      return row === undefined ? null : { did, ...row };
    },
    /** Ends the change `begin` gave. A page queued or tried again since stays, owed something only from now on. */
    done: async ({ did, version, dueAt }: PageChange): Promise<void> => {
      await db.execute(sql`
        WITH finished AS (
          DELETE FROM appview.page_change
          WHERE did = ${did} AND version = ${version}::uuid AND due_at = ${dueAt}::timestamptz)
        UPDATE appview.page_change SET owed_since = clock_timestamp()
        WHERE did = ${did} AND (version <> ${version}::uuid OR due_at <> ${dueAt}::timestamptz)`);
    },
    /**
     * Notes that the try `begin` gave left only what needs the member to sign in, or their account to be active. Whoever asks for the page moves
     * `due_at`, which ends that, the indexer and an older release too.
     */
    waits: async ({ did, version, dueAt }: PageChange): Promise<void> => {
      await db.execute(sql`
        UPDATE appview.page_change SET sign_in_awaited = due_at
        WHERE did = ${did} AND version = ${version}::uuid AND due_at = ${dueAt}::timestamptz`);
    },
    /**
     * Puts the next try off when the one `begin` gave left only pictures that could not leave the public repo: after a day
     * of tries to a day, and twice as long each time. Whoever asks for the page moves `due_at` to now.
     */
    rarely: async ({ did, version, dueAt, tries }: PageChange): Promise<void> => {
      if (tries < DAY_TRIES) return;
      await db.execute(sql`
        UPDATE appview.page_change
           SET due_at = now() + interval '1 day' * power(2, least(${tries - DAY_TRIES}::int, ${RARE_DOUBLINGS}::int))
         WHERE did = ${did} AND version = ${version}::uuid AND due_at = ${dueAt}::timestamptz`);
    },
    /** Notes that the queued page could not be read. Answers whether it has not been for a day, whatever changed since. */
    unread: async (did: Did): Promise<boolean> => {
      const [row] = await db.execute<{ overdue: boolean }>(sql`
        UPDATE appview.page_change SET unread_since = coalesce(unread_since, clock_timestamp())
        WHERE did = ${did}
        RETURNING unread_since <= clock_timestamp() - ${UNREAD}::interval AS overdue`);
      return row?.overdue === true;
    },
    /** The page was read, so its next day starts with the next try that cannot. */
    read: async (did: Did): Promise<void> => {
      await db
        .update(appviewPageChange)
        .set({ unreadSince: null })
        .where(and(eq(appviewPageChange.did, did), isNotNull(appviewPageChange.unreadSince)));
    },
    enqueue: async (did: Did): Promise<void> => {
      await db
        .insert(appviewPageChange)
        .values({ did })
        .onConflictDoUpdate({
          target: appviewPageChange.did,
          set: { dueAt: sql`now()`, version: sql`pg_catalog.gen_random_uuid()` },
        });
    },
    /**
     * `enqueue` for a member alone: nobody can say what their page or a card of it is now. Signed in or not, since the
     * page is public and is read without them. A look that is under way may have been too early, so it is not the last.
     */
    doubt: async (did: Did): Promise<void> => {
      await db.execute(sql`
        INSERT INTO appview.page_change (did)
        SELECT did FROM app.member m
         WHERE did = ${did} AND NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = m.did)
           AND NOT EXISTS (SELECT 1 FROM app.erasure_pending e WHERE e.did = m.did)
        ON CONFLICT (did) DO UPDATE SET due_at = now(), version = pg_catalog.gen_random_uuid()`);
    },
    /**
     * Queues the pages whose changes nothing else would find. `compared`: the index is compared with every PDS each day
     * (wiring/index-comparison.ts), which finds the changes of those it has. Left then are a page it does not have, one
     * whose host does not serve the account, and one whose level its own record has not confirmed: that is closed to
     * everyone but its owner until it was read, whether they are signed in or not. Without that, every signed-in member's.
     */
    sweep: async (compared: boolean): Promise<void> => {
      await db.execute(sql`
        INSERT INTO appview.page_change (did)
        SELECT did FROM app.oauth_session o
         WHERE NOT EXISTS (SELECT 1 FROM app.erasure_pending e WHERE e.did = o.did)
           AND (NOT ${compared}::boolean OR EXISTS (SELECT 1 FROM appview.account a WHERE a.did = o.did AND NOT a.active))
        UNION
        SELECT m.did FROM app.member m LEFT JOIN app.profile_level l ON l.did = m.did
         WHERE NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = m.did)
           AND (l.verified IS NOT TRUE OR (${compared}::boolean AND NOT EXISTS (
             SELECT 1 FROM appview.record r
              WHERE r.did = m.did AND r.collection = ${PAGE_COLLECTION} AND r.rkey = ${MAIN_PAGE}
                AND NOT r.unconfirmed)))
        ON CONFLICT (did) DO NOTHING`);
    },
    /**
     * What an operator looks at: how many pages are still queued after `STUCK_TRIES`, and for how many seconds the one
     * owed the longest has been, tried or not. Neither has a page a try confirmed to wait only for its member to sign in
     * again or for their account to be active (`waits`), nor one whose member is being erased, nor one that was closed
     * because nobody could read it while its member is signed in nowhere: nobody is shown it, and a PDS that is gone for
     * good stays so. Nor has one with only pictures left after a day of tries (`rarely`), which is the only one whose next
     * try is more than six hours away.
     */
    waiting: async (): Promise<{ readonly stuck: number; readonly oldestS: number }> => {
      const [row] = await db.execute<{
        stuck: number;
        oldestS: number;
      }>(sql`
        SELECT count(*) FILTER (WHERE attempts >= ${STUCK_TRIES})::int AS stuck,
               coalesce(greatest(extract(epoch FROM now() - min(owed_since)), 0), 0)::int AS "oldestS"
          FROM appview.page_change c
         WHERE NOT EXISTS (SELECT 1 FROM app.erasure_pending e WHERE e.did = c.did)
           AND due_at <= now() + interval '6 hours'
           AND (sign_in_awaited IS DISTINCT FROM due_at OR unread_since IS NOT NULL
             OR (EXISTS (SELECT 1 FROM app.oauth_session o WHERE o.did = c.did)
               AND NOT EXISTS (SELECT 1 FROM appview.account a WHERE a.did = c.did AND NOT a.active)))
           AND NOT (unread_since IS NOT NULL
             AND EXISTS (SELECT 1 FROM app.profile_level l WHERE l.did = c.did AND NOT l.verified)
             AND NOT EXISTS (SELECT 1 FROM app.oauth_session o WHERE o.did = c.did))`);
      return row ?? { stuck: 0, oldestS: 0 };
    },
  };
}
