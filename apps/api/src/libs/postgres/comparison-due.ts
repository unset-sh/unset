// The accounts whose public records are to be compared with their PDS out of turn (appview.comparison_due). Whoever reads
// Tap notes them (appview-ingest.ts) and the API does them: whole with the login of role `indexer`
// (libs/tap/index-comparison.ts), else, as `backend`, the records nobody is shown yet (libs/tap/index-confirmation.ts).
// Raw SQL where a row is changed by what it holds, and for Postgres's own clock.
import { createDb, type Pool, type Tx } from "@unset-sh/db";
import { appviewComparisonDue, appviewRecord } from "@unset-sh/db/schema";
import { and, eq, type SQL, sql } from "drizzle-orm";
import {
  type Answer,
  type Limit,
  type Settled,
  settleUnconfirmed,
  transactionWithin,
  type Unconfirmed,
  within,
} from "./appview-ingest.ts";

/** How soon an account is due again whose PDS answers and of which something is left to ask. */
const AGAIN_MS = 5_000;

/** Claims the next `count` accounts in `order`. */
async function claimNext(tx: Tx, count: number, order: SQL): Promise<readonly string[]> {
  // Chosen once: as a subquery Postgres may run it again for each account, and each time it finds `count` others.
  const rows = await tx.execute<{ did: string }>(sql`
    WITH next AS MATERIALIZED (SELECT did FROM appview.comparison_due c WHERE due_at <= now()
      AND NOT EXISTS (SELECT 1 FROM appview.account a WHERE a.did = c.did AND NOT a.active)
      ORDER BY ${order} LIMIT ${count} FOR UPDATE SKIP LOCKED)
    UPDATE appview.comparison_due d SET attempts = attempts + 1,
      due_at = now() + LEAST(interval '1 minute' * power(2, LEAST(attempts, 10)), interval '6 hours')
    FROM next
    WHERE d.did = next.did RETURNING d.did`);
  return rows.map(({ did }) => did);
}

export type ComparisonDue = ReturnType<typeof createComparisonDue>;

export function createComparisonDue(pool: Pool) {
  const db = createDb(pool);
  return {
    /**
     * Up to `count` accounts that are due: a quarter of them those due the longest, whatever for, so that nobody waits
     * for ever, then those with an unconfirmed record first. Each is due again in a minute, then after twice as long each
     * time, up to six hours, unless a comparison of it goes through. One its host does not serve waits until it is active
     * again, as nobody would answer.
     */
    claim: (count: number, limit: Limit): Promise<readonly string[]> =>
      transactionWithin(db, limit, async (tx) => {
        const longest = await claimNext(tx, Math.floor(count / 4), sql`due_at`);
        await within(limit, tx);
        const unseen = sql`EXISTS (SELECT 1 FROM appview.record r WHERE r.did = c.did AND r.unconfirmed)`;
        return [...longest, ...(await claimNext(tx, count - longest.length, sql`${unseen} DESC, due_at`))];
      }),

    /** What `did` is due for, if anything: ask before its PDS is read, and tell `settle`. */
    async version(did: string, limit: Limit): Promise<string | undefined> {
      const [row] = await transactionWithin(db, limit, (tx) =>
        tx
          .select({ version: appviewComparisonDue.version })
          .from(appviewComparisonDue)
          .where(eq(appviewComparisonDue.did, did)),
      );
      return row?.version;
    },

    /** How many records of `did` wait to be confirmed in each collection. */
    async waiting(did: string, limit: Limit): Promise<ReadonlyMap<string, number>> {
      const rows = await transactionWithin(db, limit, (tx) =>
        tx
          .select({ collection: appviewRecord.collection, count: sql<number>`count(*)::int` })
          .from(appviewRecord)
          .where(and(eq(appviewRecord.did, did), sql`${appviewRecord.unconfirmed}`))
          .groupBy(appviewRecord.collection),
      );
      return new Map(rows.map(({ collection, count }) => [collection, count]));
    },

    /** Up to `count` records of `did` that wait to be confirmed: the next after `after`, or any of them for "any". */
    unconfirmed: (
      did: string,
      count: number,
      limit: Limit,
      after?: Pick<Unconfirmed, "collection" | "rkey"> | "any",
    ): Promise<readonly Unconfirmed[]> =>
      transactionWithin(db, limit, (tx) => {
        const { collection, rkey, rev, unconfirmed } = appviewRecord;
        return tx
          .select({ collection, rkey, rev })
          .from(appviewRecord)
          .where(
            and(
              eq(appviewRecord.did, did),
              sql`${unconfirmed}`,
              after === undefined || after === "any"
                ? undefined
                : sql`(${collection}, ${rkey}) > (${after.collection}, ${after.rkey})`,
            ),
          )
          .orderBy(...(after === "any" ? [sql`random()`] : [collection, rkey]))
          .limit(count);
      }),

    /** The PDS of `did`, asked after `version` was read, has `there` at `record` (`settleUnconfirmed`). */
    answer: (did: string, version: string, record: Unconfirmed, there: Answer, limit: Limit): Promise<Settled> =>
      transactionWithin(db, limit, (tx) => settleUnconfirmed(tx, did, version, record, there)),

    /**
     * The PDS of `did` answered, all that was asked: the account is no longer due for `version`, unless it has a record
     * left that waits. When more came in meanwhile, or with `more` left to ask, it is due again soon.
     */
    async settle(did: string, version: string | undefined, limit: Limit, more = false): Promise<void> {
      if (version === undefined) return;
      await transactionWithin(db, limit, async (tx) => {
        if (!more)
          await tx.execute(sql`
          DELETE FROM appview.comparison_due WHERE did = ${did} AND version = ${version}
            AND NOT EXISTS (SELECT 1 FROM appview.record r WHERE r.did = ${did} AND r.unconfirmed)`);
        await tx.execute(sql`
          UPDATE appview.comparison_due SET attempts = 0,
            due_at = LEAST(due_at, now() + ${AGAIN_MS} * interval '1 millisecond')
          WHERE did = ${did} AND (${more}::boolean OR version <> ${version})`);
      });
    },
  };
}
