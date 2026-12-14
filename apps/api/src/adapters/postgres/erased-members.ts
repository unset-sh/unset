// The DIDs erasure recorded in app.erased_member (member-rows.ts), as `backend`: listed for the hourly retry, and
// forgotten when the account signs in again.
import type { ErasedMembers } from "../../domains/account/erasure.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { Pool } from "./pool.ts";

export function createErasedMembers(pool: Pool): ErasedMembers {
  return {
    async pending(before, limit) {
      const rows = (await pool`
        SELECT did, erased_at FROM app.erased_member
         WHERE erased_at < ${before}
         ORDER BY erased_at
         LIMIT ${limit}`) as { did: string; erased_at: Date }[];
      return rows.flatMap((row) => {
        const did = parseDid(row.did);
        return did === null ? [] : [{ did, erasedAt: row.erased_at }];
      });
    },
    async erasedAt(did: Did) {
      const [row] = (await pool`SELECT erased_at FROM app.erased_member WHERE did = ${did}`) as { erased_at: Date }[];
      return row?.erased_at ?? null;
    },
    async returned(did: Did) {
      await pool`DELETE FROM app.erased_member WHERE did = ${did}`;
    },
  };
}
