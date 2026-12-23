// Which accounts their own host does not serve now (deactivated, suspended or taken down), as the index has it
// (appview-ingest.ts, account-checks.ts). An account it has no status of counts as served. As `backend`.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { Did } from "../../shared/identity/index.ts";
import type { Pool } from "./pool.ts";

export function createInactiveAccounts(pool: Pool) {
  const db = createDb(pool);
  /** Those of `dids` that are inactive. */
  const among = async (dids: readonly Did[]): Promise<ReadonlySet<Did>> => {
    if (dids.length === 0) return new Set();
    const rows = await db.execute<{ did: Did }>(sql`
      SELECT did FROM appview.account
       WHERE NOT active AND did IN (SELECT jsonb_array_elements_text(${JSON.stringify(dids)}::text::jsonb))`);
    return new Set(rows.map(({ did }) => did));
  };
  return {
    among,
    /**
     * What background work asks right before it opens something of `did`'s to more people or publishes it. False leaves
     * that for their return, which has their page and follows looked at (account-checks.ts); what only takes away goes on.
     */
    active: async (did: Did): Promise<boolean> => !(await among([did])).has(did),
  };
}
