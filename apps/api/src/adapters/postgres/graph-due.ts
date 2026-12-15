import type { Pool } from "./pool.ts";
import { parseDid, type Did } from "../../domains/identity/index.ts";

export type GraphDue = { readonly did: Did; readonly attempts: number };

export function createGraphDue(pool: Pool) {
  return {
    take: async (limit: number): Promise<GraphDue[]> => {
      const rows = (await pool`
        DELETE FROM app.graph_due
        WHERE did IN (
          SELECT did FROM app.graph_due WHERE due_at <= now()
          ORDER BY due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        RETURNING did, attempts`) as { did: string; attempts: number }[];
      return rows.flatMap(({ did, attempts }) => {
        const parsed = parseDid(did);
        return parsed === null ? [] : [{ did: parsed, attempts }];
      });
    },
    later: async (did: Did, attempts: number, delayMs: number): Promise<void> => {
      await pool`
        INSERT INTO app.graph_due (did, due_at, attempts)
        VALUES (${did}, now() + ${delayMs} * interval '1 millisecond', ${attempts})
        ON CONFLICT (did) DO UPDATE SET due_at = EXCLUDED.due_at, attempts = EXCLUDED.attempts
        WHERE EXCLUDED.attempts > app.graph_due.attempts`;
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
