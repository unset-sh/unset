// A member's standing as a new account (migration 20261210004955_member_trust), as `backend`. Every statement names one
// member's DID.
// Raw SQL for the writes, which ask about the account in the same statement.
import { createDb } from "@unset-sh/db";
import { eq, sql } from "drizzle-orm";
import { memberTrust } from "@unset-sh/db/schema";
import type { Did } from "../../shared/identity/index.ts";
import type { TrustPorts, TrustRow, TrustState } from "../../shared/trust.ts";
import type { Pool } from "./pool.ts";

type Row = { state: TrustState; lifts_at: Date; checked_at: Date | null };

const rowOf = (row: Row): TrustRow => ({
  state: row.state,
  liftsAt: row.lifts_at,
  checkedAt: row.checked_at,
});

export function createTrustStore(pool: Pool): TrustPorts["store"] {
  const db = createDb(pool);
  return {
    async get(did: Did) {
      const [row] = await db
        .select({
          state: sql<TrustState>`${memberTrust.state}`,
          liftsAt: memberTrust.liftsAt,
          checkedAt: memberTrust.checkedAt,
        })
        .from(memberTrust)
        .where(eq(memberTrust.did, did));
      return row ?? null;
    },
    async start(did, row) {
      // A conflict waits for the other first sight, locks its row and returns it, so both answer the one kept.
      const [kept] = await db.execute<Row>(sql`
        INSERT INTO app.member_trust (did, state, lifts_at, checked_at)
        SELECT ${did}::text, ${row.state}::text, ${row.liftsAt}::timestamptz, ${row.checkedAt}::timestamptz
         WHERE app.hold_account(${did}) = 'here'
        ON CONFLICT (did) DO UPDATE SET state = app.member_trust.state
        RETURNING state, lifts_at, checked_at`);
      return kept === undefined ? row : rowOf(kept);
    },
    async put(did, row) {
      await db.execute(sql`
        INSERT INTO app.member_trust (did, state, lifts_at, checked_at, updated_at)
        SELECT ${did}::text, ${row.state}::text, ${row.liftsAt}::timestamptz, ${row.checkedAt}::timestamptz, now()
         WHERE app.hold_account(${did}) = 'here'
        ON CONFLICT (did) DO UPDATE SET state = excluded.state, lifts_at = excluded.lifts_at,
          checked_at = excluded.checked_at, updated_at = excluded.updated_at`);
    },
  };
}
