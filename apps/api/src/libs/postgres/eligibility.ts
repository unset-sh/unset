// Whether background work may be done for a member now, the one question the page and graph jobs ask before they begin
// and again before each write (page-lease.ts). `gone`: their account was erased, or that has begun, and nothing more is
// done for them. `signed_out`: only what needs no grant of theirs. As `backend`.
// Raw SQL: one answer from several tables, which the builder has no FROM for.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { Did } from "../../shared/identity/index.ts";
import type { Pool } from "./pool.ts";

export type Eligibility = "gone" | "signed_out" | "signed_in";

export const createEligibility = (pool: Pool) => {
  const db = createDb(pool);
  return async (did: Did): Promise<Eligibility> => {
    const [row] = await db.execute<{ now: Eligibility }>(sql`
      SELECT CASE
          WHEN EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${did})
            OR EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${did}) THEN 'gone'
          WHEN EXISTS (SELECT 1 FROM app.oauth_session WHERE did = ${did}) THEN 'signed_in'
          ELSE 'signed_out'
        END AS now`);
    if (row === undefined) throw new Error("postgres: no answer");
    return row.now;
  };
};
