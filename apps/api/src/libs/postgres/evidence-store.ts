// Evidence packages (migration 20261210012545_evidence_package), as `backend`: it inserts a package and runs the
// retention sweep, counts packages that wait too long for review, and holds no grant that reads one back. Of a package
// whose match is still to be reported it reads the account alone, sealed apart from the rest.
// Raw SQL for the functions, for the insert's JSON, which the driver encodes itself, and for rows claimed with SKIP LOCKED.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { EvidenceStore } from "../../modules/image/evidence.ts";
import type { Pool } from "./pool.ts";

const MINUTE_MS = 60_000;
/** From one try to the next: twice as long each time, and at most this. */
const LONGEST_GAP_MS = 6 * 60 * MINUTE_MS;

/** A match that is still to be reported: the account, sealed to `id`. */
export type UnreportedMatch = { readonly id: string; readonly unreported: string };

export type EvidencePackages = {
  keep: EvidenceStore;
  expire(): Promise<number>;
  stale(): Promise<number>;
  /**
   * Up to `limit` whose next try is due at `now`, the longest due first. Each has the try after it set as it is taken, so
   * another process, or this one when it is cut off, does not send the same report again at once.
   */
  takeUnreported(now: Date, limit: number): Promise<UnreportedMatch[]>;
  /** Its report was taken: nothing of the account is left outside the package. */
  reported(id: string): Promise<void>;
  /** How many matches are still to be reported, and for how long the oldest has been, in seconds. */
  unreported(): Promise<{ readonly count: number; readonly oldestS: number }>;
};

export function createEvidenceStore(pool: Pool): EvidencePackages {
  const db = createDb(pool);
  return {
    async keep({ id, sealed, manifest, unreported }) {
      await db.execute(
        sql`INSERT INTO evidence.package (id, sealed, manifest, unreported)
            VALUES (${id}, ${sealed}, ${sql.param(manifest)}, ${unreported ?? null})`,
      );
    },
    async expire() {
      // Each call destroys one batch in a transaction of its own.
      for (let destroyed = 0; ;) {
        const [row] = await db.execute<{ count: number }>(sql`SELECT evidence.expire() AS count`);
        if (!row?.count) return destroyed;
        destroyed += row.count;
      }
    },
    /** Packages kept over 7 days ago that no moderator has notified or dismissed yet. */
    async stale() {
      const [row] = await db.execute<{ count: number }>(sql`SELECT evidence.stale_count() AS count`);
      return row?.count ?? 0;
    },
    async takeUnreported(now, limit) {
      const rows = await db.execute<UnreportedMatch>(sql`
        WITH due AS MATERIALIZED (
          SELECT id FROM evidence.package
           WHERE unreported IS NOT NULL AND report_next_at <= ${now}::timestamptz
           ORDER BY report_next_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        UPDATE evidence.package AS held
           SET report_tries = held.report_tries + 1,
               report_next_at = ${now}::timestamptz + least(
                 ${5 * MINUTE_MS} * power(2, least(held.report_tries, 20)), ${LONGEST_GAP_MS}) * interval '1 millisecond'
          FROM due
         WHERE held.id = due.id
        RETURNING held.id, held.unreported`);
      return [...rows];
    },
    async reported(id) {
      await db.execute(sql`UPDATE evidence.package SET unreported = NULL WHERE id = ${id}::uuid`);
    },
    async unreported() {
      const [row] = await db.execute<{ count: number; oldest: number }>(sql`
        SELECT count(*)::int AS count,
               coalesce(floor(extract(epoch FROM now() - min(created_at))), 0)::int AS oldest
          FROM evidence.package WHERE unreported IS NOT NULL`);
      return { count: row?.count ?? 0, oldestS: row?.oldest ?? 0 };
    },
  };
}
