import type { Pool } from "./pool.ts";
import { parseDid, type Did } from "../../domains/identity/index.ts";

export type PageChange = { readonly did: Did; readonly attempts: number };

export function createPageChanges(pool: Pool) {
  return {
    take: async (limit: number): Promise<PageChange[]> => {
      const rows = (await pool`
        DELETE FROM appview.page_change
        WHERE did IN (
          SELECT did FROM appview.page_change WHERE due_at <= now()
          ORDER BY due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        RETURNING did, attempts`) as { did: string; attempts: number }[];
      return rows.flatMap(({ did, attempts }) => {
        const parsed = parseDid(did);
        return parsed === null ? [] : [{ did: parsed, attempts }];
      });
    },
    later: async (change: PageChange, delayMs: number): Promise<void> => {
      await pool`
        INSERT INTO appview.page_change (did, due_at, attempts)
        VALUES (${change.did}, now() + ${delayMs} * interval '1 millisecond', ${change.attempts + 1})
        ON CONFLICT (did) DO NOTHING`;
    },
  };
}
