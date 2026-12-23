// A member's "Search and AI" choices (migration 20261202204000_discoverability), as `backend`. Every statement but the
// listing names one member's DID, the caller's own from the session. Saving all off deletes the row: no row is the
// same as all off, so nothing is kept that says nothing.
import {
  DISCOVERABILITY_OFF,
  type DiscoverabilityStore,
  isAllOff,
} from "../../modules/profile/discoverability/discoverability.ts";
import type { Did } from "../../shared/identity/index.ts";
import { StoreError } from "../../shared/store-error.ts";
import type { Pool } from "./pool.ts";

type Row = {
  search_engines: boolean;
  ai_search: boolean;
  search_title: string | null;
  search_description: string | null;
};

export function createDiscoverabilityStore(pool: Pool): DiscoverabilityStore {
  return {
    async get(did) {
      const [row] = (await pool`
        SELECT search_engines, ai_search, search_title, search_description
          FROM app.discoverability WHERE did = ${did}`) as Row[];
      if (row === undefined) return DISCOVERABILITY_OFF;
      return {
        searchEngines: row.search_engines,
        aiSearch: row.ai_search,
        title: row.search_title ?? "",
        description: row.search_description ?? "",
      };
    },
    async save({ did, userId }, value) {
      if (isAllOff(value)) {
        const [held] = (await pool`
          WITH held AS MATERIALIZED (SELECT app.hold_account(${did}, ${userId}::uuid) AS state),
               off AS (DELETE FROM app.discoverability USING held WHERE did = ${did} AND held.state = 'here')
          SELECT state FROM held`) as { state: string }[];
        if (held?.state !== "here") throw new StoreError("store.superseded");
        return;
      }
      // One statement, so two saves at once leave the later one whole, with no read in between.
      const saved: unknown[] = await pool`
        INSERT INTO app.discoverability (did, search_engines, ai_search, search_title, search_description, updated_at)
        SELECT ${did}::text, ${value.searchEngines}::boolean, ${value.aiSearch}::boolean, nullif(${value.title}::text, ''),
               nullif(${value.description}::text, ''), now()
         WHERE app.hold_account(${did}, ${userId}::uuid) = 'here'
        ON CONFLICT (did) DO UPDATE SET search_engines = excluded.search_engines, ai_search = excluded.ai_search,
          search_title = excluded.search_title, search_description = excluded.search_description,
          updated_at = excluded.updated_at
        RETURNING did`;
      if (saved.length === 0) throw new StoreError("store.superseded");
    },
    async optedIn(kind, limit) {
      // Ordered by DID, so a capped list keeps the same members from one fetch to the next.
      const rows = (
        kind === "search-engines"
          ? await pool`SELECT did FROM app.discoverability WHERE search_engines ORDER BY did LIMIT ${limit}`
          : await pool`SELECT did FROM app.discoverability WHERE ai_search ORDER BY did LIMIT ${limit}`
      ) as { did: string }[];
      return rows.map((row) => row.did as Did);
    },
  };
}
