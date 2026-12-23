// A member's "Search and AI" choices (migration 20261202204000_discoverability), as `backend`. Every statement but the
// listing names one member's DID, the caller's own from the session. Saving all off deletes the row: no row is the
// same as all off, so nothing is kept that says nothing.
import {
  DISCOVERABILITY_OFF,
  type DiscoverabilityStore,
  isAllOff,
} from "../../modules/profile/discoverability/discoverability.ts";
import type { Did } from "../../shared/identity/index.ts";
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
    async save(did, value) {
      if (isAllOff(value)) {
        await pool`DELETE FROM app.discoverability WHERE did = ${did}`;
        return;
      }
      // One statement, so two saves at once leave the later one whole, with no read in between.
      await pool`
        INSERT INTO app.discoverability (did, search_engines, ai_search, search_title, search_description, updated_at)
        VALUES (${did}, ${value.searchEngines}, ${value.aiSearch}, nullif(${value.title}, ''),
                nullif(${value.description}, ''), now())
        ON CONFLICT (did) DO UPDATE SET search_engines = excluded.search_engines, ai_search = excluded.ai_search,
          search_title = excluded.search_title, search_description = excluded.search_description,
          updated_at = excluded.updated_at`;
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
