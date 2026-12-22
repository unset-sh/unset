import type { Pool } from "./pool.ts";
import { parseDid, type Did } from "../../domains/identity/index.ts";

export type PageChange = { readonly did: Did; readonly attempts: number; readonly lease: string };

const PAGE_CHANGE_LEASE_MS = 5 * 60_000;
/** Longer than one level takes to reach both stores (wiring/authz.ts), every timeout run out. */
const RECORDING_MS = 60_000;

/** How long a page nobody can read keeps its level: long enough for a PDS that is down for hours to come back. */
export const UNREAD = "1 day";

/** A change queued before the work that would need it. `alone`: nothing else had queued the page. */
export type QueuedAhead = { readonly did: Did; readonly lease: string; readonly alone: boolean };

export type PageChanges = ReturnType<typeof createPageChanges>;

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
    /** Notes that the queued page could not be read. Answers whether it has not been for a day, whatever changed since. */
    unread: async (did: Did): Promise<boolean> => {
      const [row] = (await pool`
        UPDATE appview.page_change SET unread_since = coalesce(unread_since, clock_timestamp())
        WHERE did = ${did}
        RETURNING unread_since <= clock_timestamp() - ${UNREAD}::interval AS overdue`) as { overdue: boolean }[];
      return row?.overdue === true;
    },
    /** The page was read, so its next day starts with the next try that cannot. */
    read: async (did: Did): Promise<void> => {
      await pool`UPDATE appview.page_change SET unread_since = NULL WHERE did = ${did} AND unread_since IS NOT NULL`;
    },
    enqueue: async (did: Did): Promise<void> => {
      await pool`
        INSERT INTO appview.page_change (did) VALUES (${did})
        ON CONFLICT (did) DO UPDATE SET due_at = now()`;
    },
    /**
     * Queues the page for once the caller must have finished, in case it does not. Always moves `due_at`, so whoever
     * queued the page before no longer matches it, and neither takes the change from the other.
     */
    ahead: async (did: Did): Promise<QueuedAhead> => {
      const [row] = (await pool`
        INSERT INTO appview.page_change AS c (did, due_at)
        VALUES (${did}, clock_timestamp() + ${RECORDING_MS} * interval '1 millisecond')
        ON CONFLICT (did) DO UPDATE
          SET due_at = excluded.due_at + CASE WHEN c.due_at = excluded.due_at THEN interval '1 microsecond' ELSE '0' END
        RETURNING due_at::text AS lease, old.did IS NULL AS alone`) as { lease: string; alone: boolean }[];
      if (row === undefined) throw new Error("postgres: page change not queued");
      return { did, ...row };
    },
    /** Takes back what `ahead` queued, unless someone else needs the page looked at, before or since. */
    finished: async ({ did, lease, alone }: QueuedAhead): Promise<void> => {
      if (alone) await pool`DELETE FROM appview.page_change WHERE did = ${did} AND due_at = ${lease}::timestamptz`;
    },
    sweep: async (): Promise<void> => {
      await pool`
        INSERT INTO appview.page_change (did)
        SELECT DISTINCT did FROM app.oauth_session
        ON CONFLICT (did) DO NOTHING`;
    },
  };
}
