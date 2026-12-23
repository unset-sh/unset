// Evidence packages (migration 20261210012545_evidence_package), as `backend`: it inserts a package and runs the
// retention sweep, counts packages that wait too long for review, and holds no grant that reads one back.
// Raw SQL for the functions, and for the insert's JSON, which the driver encodes itself.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { EvidenceStore } from "../../modules/image/evidence.ts";
import type { Pool } from "./pool.ts";

export function createEvidenceStore(pool: Pool): {
  keep: EvidenceStore;
  expire(): Promise<number>;
  stale(): Promise<number>;
} {
  const db = createDb(pool);
  return {
    async keep({ id, sealed, manifest }) {
      await db.execute(
        sql`INSERT INTO evidence.package (id, sealed, manifest) VALUES (${id}, ${sealed}, ${sql.param(manifest)})`,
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
  };
}
