// A member's standing as a new account (migration 20261210004955_member_trust), as `backend`. Every statement names one
// member's DID.
import type { Did } from "../../domains/identity/index.ts";
import type { TrustPorts, TrustRow, TrustState } from "../../domains/trust/trust.ts";
import type { Pool } from "./pool.ts";

type Row = { state: TrustState; lifts_at: Date; checked_at: Date | null };

const rowOf = (row: Row): TrustRow => ({
  state: row.state,
  liftsAt: row.lifts_at,
  checkedAt: row.checked_at,
});

export function createTrustStore(pool: Pool): TrustPorts["store"] {
  return {
    async get(did: Did) {
      const [row] = (await pool`
        SELECT state, lifts_at, checked_at FROM app.member_trust WHERE did = ${did}`) as Row[];
      return row === undefined ? null : rowOf(row);
    },
    async start(did, row) {
      // One statement, so two first sights at once keep one row and both answer it.
      const [kept] = (await pool`
        WITH made AS (
          INSERT INTO app.member_trust (did, state, lifts_at, checked_at)
          VALUES (${did}, ${row.state}, ${row.liftsAt}, ${row.checkedAt})
          ON CONFLICT (did) DO NOTHING
          RETURNING state, lifts_at, checked_at)
        SELECT state, lifts_at, checked_at FROM made
        UNION ALL
        SELECT state, lifts_at, checked_at FROM app.member_trust WHERE did = ${did} AND NOT EXISTS (SELECT 1 FROM made)`) as Row[];
      return kept === undefined ? row : rowOf(kept);
    },
    async put(did, row) {
      await pool`
        INSERT INTO app.member_trust (did, state, lifts_at, checked_at, updated_at)
        VALUES (${did}, ${row.state}, ${row.liftsAt}, ${row.checkedAt}, now())
        ON CONFLICT (did) DO UPDATE SET state = excluded.state, lifts_at = excluded.lifts_at,
          checked_at = excluded.checked_at, updated_at = excluded.updated_at`;
    },
  };
}
