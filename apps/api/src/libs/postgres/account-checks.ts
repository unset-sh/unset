// Accounts held as inactive that were since reported active (appview-ingest.ts) or signed in: each stays hidden until
// its PDS says it is active. An answer counts only while the row is the one the question was asked about, by its
// `updated_at`, which every status write changes. As `backend`.
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { Pool } from "./pool.ts";

export type AccountCheck = { readonly did: Did; readonly attempts: number; readonly version: string };

const LEASE = "5 minutes";

export function createAccountChecks(pool: Pool) {
  return {
    async take(limit: number): Promise<AccountCheck[]> {
      const rows = (await pool`
        UPDATE appview.account SET check_due_at = now() + ${LEASE}::interval
        WHERE did IN (
          SELECT did FROM appview.account WHERE check_due_at <= now()
          ORDER BY check_due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        RETURNING did, check_attempts AS attempts, updated_at::text AS version`) as {
        did: string;
        attempts: number;
        version: string;
      }[];
      return rows.flatMap(({ did, attempts, version }) => {
        const parsed = parseDid(did);
        return parsed === null ? [] : [{ did: parsed, attempts, version }];
      });
    },
    async settle(check: AccountCheck, answer: { readonly active: boolean; readonly status?: string }): Promise<void> {
      await pool`
        UPDATE appview.account
        SET active = ${answer.active}, check_due_at = NULL, check_attempts = 0, updated_at = clock_timestamp(),
          status = CASE WHEN ${answer.active}::boolean THEN 'active' ELSE coalesce(${answer.status ?? null}::text, status) END
        WHERE did = ${check.did} AND NOT active AND updated_at = ${check.version}::timestamptz`;
    },
    async later(check: AccountCheck, delayMs: number): Promise<void> {
      await pool`
        UPDATE appview.account
        SET check_due_at = now() + ${delayMs} * interval '1 millisecond', check_attempts = check_attempts + 1
        WHERE did = ${check.did} AND NOT active AND updated_at = ${check.version}::timestamptz`;
    },
    /** Asks again about an account held as inactive; an active one is left alone. */
    async request(did: Did): Promise<void> {
      await pool`UPDATE appview.account SET check_due_at = now(), check_attempts = 0 WHERE did = ${did} AND NOT active`;
    },
  };
}
