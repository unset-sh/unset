// Which plugins' stored values are being deleted from a member's data server (app.plugin_deletion), as `backend`. A row
// is there from before the first delete until nothing is left, so a deletion that stopped is seen and finished.
import { createDb } from "@unset-sh/db";
import { pluginDeletion } from "@unset-sh/db/schema";
import { and, eq, sql } from "drizzle-orm";
import type { PluginDeletions } from "../../modules/plugins/contracts.ts";
import { StoreError } from "../../shared/store-error.ts";
import type { Pool } from "./pool.ts";

/** Which deletion a row is of: `begin` moves the time on, even when the clock did not. */
const version = sql<string>`extract(epoch FROM ${pluginDeletion.startedAt})::text`;
const isOf = (did: string, space: string) => and(eq(pluginDeletion.did, did), eq(pluginDeletion.space, space));

export function createPluginDeletions(pool: Pool): PluginDeletions {
  const db = createDb(pool);
  return {
    async begin({ did, userId }, space) {
      const [begun] = await db.execute<{ version: string }>(sql`
        INSERT INTO app.plugin_deletion AS held (did, space)
        SELECT ${did}::text, ${space}::text WHERE app.hold_account(${did}, ${userId}::uuid) = 'here'
        ON CONFLICT (did, space) DO UPDATE
          SET started_at = greatest(excluded.started_at, held.started_at + interval '1 microsecond')
        RETURNING extract(epoch FROM started_at)::text AS version`);
      // Nothing is deleted without its row, so a refused one must not look begun.
      if (begun === undefined) throw new StoreError("store.superseded");
      return begun.version;
    },
    async stands({ did, userId }, space, begun) {
      const [row] = await db.select({ version }).from(pluginDeletion).where(isOf(did, space));
      if (row !== undefined) return row.version === begun ? "own" : "newer";
      // An account's deletion takes the row as well, and may leave the values.
      const [account] = await db.execute<{ stands: string }>(
        sql`SELECT app.hold_account(${did}, ${userId}::uuid) AS stands`,
      );
      if (account?.stands !== "here") throw new StoreError("store.superseded");
      return "ended";
    },
    async end(did, space, begun) {
      await db.delete(pluginDeletion).where(and(isOf(did, space), sql`${version} = ${begun}`));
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
