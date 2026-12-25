// The passes that have every account of the index compared with its PDS (libs/tap/index-comparison.ts): since when one is
// wanted, and when the last began and ended (appview.comparison_pass). In Postgres, as any copy of the API may do the
// comparing, and a wish outlives the copy that had it. As role `indexer`, on Postgres's own clock.
import { createDb, type Pool } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { type Limit, transactionWithin } from "./appview-ingest.ts";

/** A pass that was asked for begins no sooner than this after the last one ended, nor sooner than that one took. */
const APART_MS = 15 * 60_000;
const PASS = "everyone";

/** What a pass came to: how long it took, and what was put right meanwhile. */
export type PassDone = { readonly ms: number; readonly count: number };
export type ComparisonPass = ReturnType<typeof createComparisonPass>;

export function createComparisonPass(pool: Pool, apartMs = APART_MS) {
  const db = createDb(pool);
  return {
    /** Another pass is wanted: it is remembered until one begins. */
    async want(limit: Limit): Promise<void> {
      await transactionWithin(db, limit, (tx) =>
        tx.execute(sql`
          INSERT INTO appview.comparison_pass AS p (pass, wanted_at) VALUES (${PASS}, clock_timestamp())
          ON CONFLICT (pass) DO UPDATE SET wanted_at = COALESCE(p.wanted_at, excluded.wanted_at)`),
      );
    },

    /** Whether one is wanted and may begin: none is under way, and the last is long enough ago. */
    async mayBegin(limit: Limit): Promise<boolean> {
      const rows = await transactionWithin(db, limit, (tx) =>
        tx.execute(sql`
          SELECT 1 FROM appview.comparison_pass WHERE pass = ${PASS} AND wanted_at IS NOT NULL AND (began_at IS NULL
            OR ended_at + GREATEST(${apartMs} * interval '1 millisecond', ended_at - began_at) <= clock_timestamp())`),
      );
      return rows.length > 0;
    },

    /**
     * A pass begins, and is what was wanted; with `goesOn` the one that was cut off goes on. Returns its name for `end`.
     */
    async begin(goesOn: boolean, limit: Limit): Promise<string> {
      const [row] = await transactionWithin(db, limit, async (tx) => {
        await tx.execute(sql`
          INSERT INTO appview.comparison_pass AS p (pass, began_at) VALUES (${PASS}, clock_timestamp())
          ON CONFLICT (pass) DO UPDATE SET wanted_at = NULL, began_at = excluded.began_at, ended_at = NULL,
            corrected = 0
          WHERE NOT ${goesOn}::boolean OR p.began_at IS NULL OR p.ended_at IS NOT NULL`);
        return tx.execute<{ name: string }>(sql`
          SELECT (extract(epoch FROM began_at) * 1000000)::bigint::text AS name
          FROM appview.comparison_pass WHERE pass = ${PASS}`);
      });
      if (row === undefined) throw new Error("the pass was not noted");
      return row.name;
    },

    /** Adds to what was put right during the pass under way. */
    async putRight(count: number, limit: Limit): Promise<void> {
      await transactionWithin(db, limit, (tx) =>
        tx.execute(sql`
          UPDATE appview.comparison_pass SET corrected = corrected + ${count}
          WHERE pass = ${PASS} AND began_at IS NOT NULL AND ended_at IS NULL`),
      );
    },

    /** The pass `name` is over; undefined when another began since, or it was over already. */
    async end(name: string, limit: Limit): Promise<PassDone | undefined> {
      const [done] = await transactionWithin(db, limit, (tx) =>
        tx.execute<PassDone>(sql`
          UPDATE appview.comparison_pass SET ended_at = clock_timestamp()
          WHERE pass = ${PASS} AND ended_at IS NULL AND (extract(epoch FROM began_at) * 1000000)::bigint::text = ${name}
          RETURNING round(extract(epoch FROM ended_at - began_at) * 1000)::int AS ms, corrected AS count`),
      );
      return done;
    },
  };
}
