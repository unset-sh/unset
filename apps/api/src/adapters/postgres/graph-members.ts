// Page stored OAuth grants without reading or unsealing their tokens.
import type { Pool } from "./pool.ts";
import { parseDid, type Did } from "../../domains/identity/index.ts";

export function createGraphMembers(pool: Pool) {
  return async (after: string | undefined, limit: number): Promise<{ dids: Did[]; cursor?: string }> => {
    const rows = (await pool`
      SELECT did FROM app.oauth_session
      WHERE (${after ?? null}::text IS NULL OR did > ${after ?? null}::text)
      ORDER BY did LIMIT ${limit}`) as { did: string }[];
    const last = rows.at(-1);
    return {
      dids: rows.flatMap(({ did }) => {
        const parsed = parseDid(did);
        return parsed === null ? [] : [parsed];
      }),
      ...(rows.length === limit && last !== undefined ? { cursor: last.did } : {}),
    };
  };
}
