// Whether an account is an unset member, for a public page that holds no unset record yet: it signed in (its OAuth
// grant is stored) or it holds a chat account; and whether unset.sh knows it at all, as a member or by its records in
// the AppView index, unless it deleted its unset.sh account or began to; one its host does not serve is hidden. As `backend`,
// which reads these tables.
// Raw SQL: one answer from several tables, which the builder has no FROM for.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { MembersPort } from "../../modules/profile/contracts.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Pool } from "./pool.ts";

/** Whether an account is a member. */
export function createMemberCheck(pool: Pool): MembersPort["has"] {
  const db = createDb(pool);
  return async (did) => {
    const [row] = await db.execute<{ member: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM app.oauth_session WHERE did = ${did})
        OR EXISTS (SELECT 1 FROM app.chat_account WHERE did = ${did}) AS member`);
    return row?.member === true;
  };
}

/** `covered`: whether Tap listens to the server the account is on now; of an active one elsewhere its host is asked. */
export function createMembers(pool: Pool, covered: (did: Did) => Promise<boolean>): MembersPort {
  const db = createDb(pool);
  return {
    has: createMemberCheck(pool),
    async standing(did) {
      const [row] = await db.execute<{
        erased: boolean;
        inactive: boolean;
        recorded: boolean;
        known: boolean;
      }>(sql`
        SELECT EXISTS (SELECT 1 FROM app.account_leaving WHERE did = ${did}) AS erased,
          EXISTS (SELECT 1 FROM appview.account WHERE did = ${did} AND NOT active) AS inactive,
          EXISTS (SELECT 1 FROM appview.account WHERE did = ${did}) AS recorded,
          EXISTS (SELECT 1 FROM app.oauth_session WHERE did = ${did})
            OR EXISTS (SELECT 1 FROM app.chat_account WHERE did = ${did})
            OR EXISTS (SELECT 1 FROM appview.record WHERE did = ${did} AND NOT unconfirmed) AS known`);
      if (row === undefined || row.erased) return "unknown";
      if (row.inactive) return "hidden";
      if (!row.known) return "unknown";
      return row.recorded && (await covered(did)) ? "known" : "unrecorded";
    },
  };
}
