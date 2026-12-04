// Whether an account is an unset member, for a public page that holds no unset record yet: it signed in (its OAuth
// grant is stored) or it holds a chat account. As `backend`, which reads both tables.
import type { MembersPort } from "../../modules/profile/contracts.ts";
import type { Pool } from "./pool.ts";

export function createMembers(pool: Pool): MembersPort {
  return {
    async has(did) {
      const [row] = (await pool`
        SELECT EXISTS (SELECT 1 FROM app.oauth_session WHERE did = ${did})
            OR EXISTS (SELECT 1 FROM app.chat_account WHERE did = ${did}) AS member`) as { member: boolean }[];
      return row?.member === true;
    },
  };
}
