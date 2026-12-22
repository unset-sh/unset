import type { Pool } from "./pool.ts";
import { parseDid, type Did } from "../../domains/identity/index.ts";

/** A member to visit. `place` is where the last visit stopped in their inbox; `lease` tells this visit's claim apart. */
export type GraphDue = {
  readonly did: Did;
  readonly attempts: number;
  readonly place: string | undefined;
  readonly lease: string;
};

/** Longer than a batch of visits takes, so only a member whose worker died comes back this way. */
const LEASE_MS = 15 * 60_000;

/**
 * The members the graph worker visits. A visit claims its row until it ends, so a restart loses neither row nor place.
 * The column holds `claim|place`, with no claim between visits. A change leaves the claim and only makes the row due;
 * the next visit replaces it, so one that outlived its claim finds another there and changes nothing.
 */
export function createGraphDue(pool: Pool) {
  return {
    /** Claims up to `limit` due members. Their count of failures is the visit's to put back, so a change is heard. */
    take: async (limit: number): Promise<GraphDue[]> => {
      const rows = (await pool`
        WITH due AS (
          SELECT did, attempts, substr(place, strpos(place, '|') + 1) AS place FROM app.graph_due WHERE due_at <= now()
          ORDER BY due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        UPDATE app.graph_due AS held
        SET due_at = now() + ${LEASE_MS} * interval '1 millisecond', attempts = 0,
            place = (now() + ${LEASE_MS} * interval '1 millisecond')::text || '|' || COALESCE(due.place, '')
        FROM due WHERE held.did = due.did
        RETURNING held.did, due.attempts, NULLIF(due.place, '') AS place, held.due_at::text AS lease`) as {
        did: string;
        attempts: number;
        place: string | null;
        lease: string;
      }[];
      return rows.flatMap(({ did, attempts, place, lease }) => {
        const parsed = parseDid(did);
        return parsed === null ? [] : [{ did: parsed, attempts, place: place ?? undefined, lease }];
      });
    },
    /** Ends a visit that comes back in `delayMs`, or sooner when something asked for that meanwhile. */
    later: async ({ did, lease }: GraphDue, attempts: number, delayMs: number, place?: string): Promise<void> => {
      await pool`
        UPDATE app.graph_due SET
          place = ${place === undefined ? null : `|${place}`},
          due_at = CASE WHEN due_at = ${lease}::timestamptz OR attempts < ${attempts}
            THEN now() + ${delayMs} * interval '1 millisecond'
            ELSE LEAST(due_at, now() + ${delayMs} * interval '1 millisecond') END,
          attempts = GREATEST(attempts, ${attempts})
        WHERE did = ${did} AND split_part(place, '|', 1) = ${lease}`;
    },
    /** Ends a visit with nothing left to do; a change that arrived meanwhile keeps the member due. */
    done: async ({ did, lease }: GraphDue): Promise<void> => {
      await pool`
        WITH finished AS (
          DELETE FROM app.graph_due
          WHERE did = ${did} AND due_at = ${lease}::timestamptz AND split_part(place, '|', 1) = ${lease})
        UPDATE app.graph_due SET place = NULL
        WHERE did = ${did} AND due_at <> ${lease}::timestamptz AND split_part(place, '|', 1) = ${lease}`;
    },
    /** Has a member visited within `delayMs`, unless they wait out a failure. */
    within: async (did: Did, delayMs: number): Promise<void> => {
      await pool`
        INSERT INTO app.graph_due (did, due_at) VALUES (${did}, now() + ${delayMs} * interval '1 millisecond')
        ON CONFLICT (did) DO UPDATE SET due_at = LEAST(app.graph_due.due_at, EXCLUDED.due_at)
        WHERE app.graph_due.attempts = 0`;
    },
    changed: async (did: Did): Promise<void> => {
      await pool`
        INSERT INTO app.graph_due (did) VALUES (${did})
        ON CONFLICT (did) DO UPDATE SET due_at = now() WHERE app.graph_due.attempts = 0`;
    },
    sweep: async (): Promise<void> => {
      await pool`
        INSERT INTO app.graph_due (did)
        SELECT DISTINCT did FROM app.oauth_session
        ON CONFLICT (did) DO NOTHING`;
    },
  };
}
