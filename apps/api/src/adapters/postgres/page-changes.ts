import type { Pool } from "./pool.ts";
import { parseDid, type Did } from "../../domains/identity/index.ts";

export type PageChange = { readonly did: Did; readonly attempts: number; readonly lease: string };

const PAGE_CHANGE_LEASE_MS = 5 * 60_000;

export function createPageChanges(pool: Pool, { leaseMs = PAGE_CHANGE_LEASE_MS }: { leaseMs?: number } = {}) {
  return {
    take: async (limit: number): Promise<PageChange[]> => {
      const rows = (await pool`
        UPDATE appview.page_change SET due_at = now() + ${leaseMs} * interval '1 millisecond'
        WHERE did IN (
          SELECT did FROM appview.page_change WHERE due_at <= now()
          ORDER BY due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        RETURNING did, attempts, due_at::text AS lease`) as { did: string; attempts: number; lease: string }[];
      return rows.flatMap(({ did, attempts, lease }) => {
        const parsed = parseDid(did);
        return parsed === null ? [] : [{ did: parsed, attempts, lease }];
      });
    },
    done: async (change: PageChange): Promise<void> => {
      await pool`DELETE FROM appview.page_change WHERE did = ${change.did} AND due_at = ${change.lease}::timestamptz`;
    },
    later: async (change: PageChange, delayMs: number): Promise<void> => {
      await pool`
        UPDATE appview.page_change
        SET due_at = now() + ${delayMs} * interval '1 millisecond', attempts = attempts + 1
        WHERE did = ${change.did} AND due_at = ${change.lease}::timestamptz`;
    },
    enqueue: async (did: Did): Promise<void> => {
      await pool`
        INSERT INTO appview.page_change (did) VALUES (${did})
        ON CONFLICT (did) DO UPDATE SET due_at = now()`;
    },
    sweep: async (): Promise<void> => {
      await pool`
        INSERT INTO appview.page_change (did)
        SELECT DISTINCT did FROM app.oauth_session
        ON CONFLICT (did) DO NOTHING`;
    },
  };
}
