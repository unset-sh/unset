// A member's "Search and AI" choices (migration 20261202204000_discoverability), as `backend`. Every statement but the
// listing names one member's DID, the caller's own from the session. Saving all off deletes the row: no row is the
// same as all off, so nothing is kept that says nothing.
// Raw SQL for the saves, which ask about the account in the same statement.
import { createDb } from "@unset-sh/db";
import { eq, sql } from "drizzle-orm";
import { discoverability } from "@unset-sh/db/schema";
import {
  DISCOVERABILITY_OFF,
  type DiscoverabilityStore,
  isAllOff,
} from "../../modules/profile/discoverability/discoverability.ts";
import type { Did } from "../../shared/identity/index.ts";
import { StoreError } from "../../shared/store-error.ts";
import type { Pool } from "./pool.ts";

export function createDiscoverabilityStore(pool: Pool): DiscoverabilityStore {
  const db = createDb(pool);
  return {
    async get(did) {
      const [row] = await db
        .select({
          searchEngines: discoverability.searchEngines,
          aiSearch: discoverability.aiSearch,
          title: discoverability.searchTitle,
          description: discoverability.searchDescription,
        })
        .from(discoverability)
        .where(eq(discoverability.did, did));
      if (row === undefined) return DISCOVERABILITY_OFF;
      return { ...row, title: row.title ?? "", description: row.description ?? "" };
    },
    async save({ did, userId }, value) {
      if (isAllOff(value)) {
        const [held] = await db.execute<{ state: string }>(sql`
          WITH held AS MATERIALIZED (SELECT app.hold_account(${did}, ${userId}::uuid) AS state),
               off AS (DELETE FROM app.discoverability USING held WHERE did = ${did} AND held.state = 'here')
          SELECT state FROM held`);
        if (held?.state !== "here") throw new StoreError("store.superseded");
        return;
      }
      // One statement, so two saves at once leave the later one whole, with no read in between.
      const saved = await db.execute(sql`
        INSERT INTO app.discoverability (did, search_engines, ai_search, search_title, search_description, updated_at)
        SELECT ${did}::text, ${value.searchEngines}::boolean, ${value.aiSearch}::boolean, nullif(${value.title}::text, ''),
               nullif(${value.description}::text, ''), now()
         WHERE app.hold_account(${did}, ${userId}::uuid) = 'here'
        ON CONFLICT (did) DO UPDATE SET search_engines = excluded.search_engines, ai_search = excluded.ai_search,
          search_title = excluded.search_title, search_description = excluded.search_description,
          updated_at = excluded.updated_at
        RETURNING did`);
      if (saved.length === 0) throw new StoreError("store.superseded");
    },
    async optedIn(kind, limit) {
      // Ordered by DID, so a capped list keeps the same members from one fetch to the next.
      const rows = await db
        .select({ did: discoverability.did })
        .from(discoverability)
        .where(eq(kind === "search-engines" ? discoverability.searchEngines : discoverability.aiSearch, true))
        .orderBy(discoverability.did)
        .limit(limit);
      return rows.map((row) => row.did as Did);
    },
  };
}
