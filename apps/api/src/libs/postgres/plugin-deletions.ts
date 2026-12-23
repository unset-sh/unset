// Which plugins' stored values are being deleted from a member's data server (app.plugin_deletion), as `backend`. A row
// is there from before the first delete until nothing is left, so a deletion that stopped is seen and finished.
import { createDb } from "@unset-sh/db";
import { pluginDeletion } from "@unset-sh/db/schema";
import { and, eq, sql } from "drizzle-orm";
import type { PluginDeletions } from "../../modules/plugins/space-values.ts";
import { StoreError } from "../../shared/store-error.ts";
import type { Pool } from "./pool.ts";

export function createPluginDeletions(pool: Pool): PluginDeletions {
  const db = createDb(pool);
  return {
    async begin({ did, userId }, space) {
      const begun = await db.execute(sql`
        INSERT INTO app.plugin_deletion (did, space)
        SELECT ${did}::text, ${space}::text WHERE app.hold_account(${did}, ${userId}::uuid) = 'here'
        ON CONFLICT (did, space) DO UPDATE SET started_at = excluded.started_at
        RETURNING did`);
      // Nothing is deleted without its row, so a refused one must not look begun.
      if (begun.length === 0) throw new StoreError("store.superseded");
    },
    async end(did, space) {
      await db.delete(pluginDeletion).where(and(eq(pluginDeletion.did, did), eq(pluginDeletion.space, space)));
    },
    async keys(did) {
      const rows = await db
        .select({ space: pluginDeletion.space })
        .from(pluginDeletion)
        .where(eq(pluginDeletion.did, did));
      return new Set(rows.map((row) => row.space));
    },
  };
}
