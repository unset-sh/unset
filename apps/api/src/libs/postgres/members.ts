// Whether an account signed in here and its OAuth grant is stored, or it holds a chat account. As `backend`, which reads
// these tables.
// Raw SQL: one answer from several tables, which the builder has no FROM for.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { MembersPort } from "../../modules/profile/contracts.ts";
import type { Pool } from "./pool.ts";

export function createMembers(pool: Pool): MembersPort {
  const db = createDb(pool);
  return {
    async has(did) {
      const [row] = await db.execute<{ member: boolean }>(sql`
        SELECT EXISTS (SELECT 1 FROM app.oauth_session WHERE did = ${did})
            OR EXISTS (SELECT 1 FROM app.chat_account WHERE did = ${did}) AS member`);
      return row?.member === true;
    },
  };
}
