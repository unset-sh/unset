// A member's "Search and AI" choices (migration 20261202204000_discoverability), as `backend`. Every statement but the
// listing names one member's DID, the caller's own from the session. Saving all off deletes the row: no row is the
// same as all off, so nothing is kept that says nothing.
import { createDb } from "@unset-sh/db";
import { eq, sql } from "drizzle-orm";
import { discoverability } from "@unset-sh/db/schema";
import {
  DISCOVERABILITY_OFF,
  type DiscoverabilityStore,
  isAllOff,
} from "../../modules/profile/discoverability/discoverability.ts";
import type { Did } from "../../shared/identity/index.ts";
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
    async save(did, value) {
      if (isAllOff(value)) {
        await db.delete(discoverability).where(eq(discoverability.did, did));
        return;
      }
      // One statement, so two saves at once leave the later one whole, with no read in between.
      const choices = {
        searchEngines: value.searchEngines,
        aiSearch: value.aiSearch,
        searchTitle: value.title || null,
        searchDescription: value.description || null,
        updatedAt: sql`now()`,
      };
      await db
        .insert(discoverability)
        .values({ did, ...choices })
        .onConflictDoUpdate({ target: discoverability.did, set: choices });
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
