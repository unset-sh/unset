// Accounts whose own PDS is asked whether it serves them. One held as inactive that was since reported active
// (appview-ingest.ts) or signed in stays hidden until its PDS says it is active. Every member's is asked about once an
// hour besides, so a status the indexer never heard of is wrong for a while and not for good. An answer counts only
// while the row is the one the question was asked about, by its `updated_at`, which every status write changes. As
// `backend`.
// Raw SQL where rows are taken with SKIP LOCKED or a value is worked out from the row or the clock.
import { createDb } from "@unset-sh/db";
import { and, eq, sql } from "drizzle-orm";
import { appviewAccount } from "@unset-sh/db/schema";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { Pool } from "./pool.ts";

export type AccountCheck = { readonly did: Did; readonly attempts: number; readonly version: string };

const LEASE = "5 minutes";
/** How often every member's account is asked about; the questions of one look are spread over as long. */
const EVERY = "1 hour";

export function createAccountChecks(pool: Pool) {
  const db = createDb(pool);
  return {
    async take(limit: number): Promise<AccountCheck[]> {
      const rows = await db.execute<{
        did: string;
        attempts: number;
        version: string;
      }>(sql`
        WITH due AS MATERIALIZED (
          SELECT did FROM appview.account WHERE check_due_at <= now()
          ORDER BY active, check_due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        UPDATE appview.account AS held SET check_due_at = now() + ${LEASE}::interval
          FROM due WHERE held.did = due.did
        RETURNING held.did, held.check_attempts AS attempts, held.updated_at::text AS version`);
      return rows.flatMap(({ did, attempts, version }) => {
        const parsed = parseDid(did);
        return parsed === null ? [] : [{ did: parsed, attempts, version }];
      });
    },
    /**
     * An account that is active again has its member's page and follows looked at now: what waited for it is done then.
     * Their inbox is read from its start, since a visit meanwhile passed over what it may not apply.
     */
    async settle(check: AccountCheck, answer: { readonly active: boolean; readonly status?: string }): Promise<void> {
      await db.execute(sql`
        -- Before the account's row, as an erasure takes them.
        WITH held AS MATERIALIZED (SELECT app.hold_account(${check.did}) AS state),
        settled AS (
          UPDATE appview.account
          SET active = ${answer.active}, check_due_at = NULL, check_attempts = 0,
            updated_at = CASE WHEN active AND ${answer.active}::boolean THEN updated_at ELSE clock_timestamp() END,
            status = CASE WHEN ${answer.active}::boolean THEN 'active'
              ELSE coalesce(${answer.status ?? null}::text, CASE WHEN active THEN 'inactive' ELSE status END) END
          FROM held
          WHERE did = ${check.did} AND updated_at = ${check.version}::timestamptz
          RETURNING did, held.state = 'here' AND active AND NOT old.active AS returned),
        returned AS (
          SELECT did FROM settled WHERE returned
             AND EXISTS (SELECT 1 FROM app.member WHERE did = ${check.did})),
        page AS (
          INSERT INTO appview.page_change (did) SELECT did FROM returned
          ON CONFLICT (did) DO UPDATE SET due_at = now(), version = pg_catalog.gen_random_uuid())
        INSERT INTO app.graph_due AS held (did) SELECT did FROM returned
        ON CONFLICT (did) DO UPDATE SET due_at = now(), attempts = 0, place = NULL,
          owed_since = LEAST(held.owed_since, now()), version = pg_catalog.gen_random_uuid()`);
    },
    async later(check: AccountCheck, delayMs: number): Promise<void> {
      await db.execute(sql`
        UPDATE appview.account
        SET check_due_at = now() + ${delayMs} * interval '1 millisecond', check_attempts = check_attempts + 1
        WHERE did = ${check.did} AND updated_at = ${check.version}::timestamptz`);
    },
    /** Has every member's account asked about within the hour, unless a question about it waits already. */
    async sweep(): Promise<void> {
      await db.execute(sql`
        UPDATE appview.account a SET check_due_at = now() + random() * ${EVERY}::interval, check_attempts = 0
         WHERE check_due_at IS NULL AND EXISTS (SELECT 1 FROM app.member m WHERE m.did = a.did)`);
    },
    /** Asks now about an account held as inactive; an active one is left alone. */
    async request(did: Did): Promise<void> {
      await db
        .update(appviewAccount)
        .set({ checkDueAt: sql`now()`, checkAttempts: 0 })
        .where(and(eq(appviewAccount.did, did), eq(appviewAccount.active, false)));
    },
  };
}
