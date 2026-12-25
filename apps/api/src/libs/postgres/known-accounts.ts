// What this server's own tables say of an account that has nothing to do with its profile: who is a member is the
// profile's to say. As `backend`, which reads these tables. Raw SQL: one answer from several tables, which the builder
// has no FROM for.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { Did } from "../../shared/identity/index.ts";
import type { Pool } from "./pool.ts";

export function createKnownAccounts(pool: Pool) {
  const db = createDb(pool);
  return {
    /** Whether unset holds the account's OAuth grant, or it has a chat account: what keeps its address in the cache. */
    async signedInOrInChat(did: Did): Promise<boolean> {
      const [row] = await db.execute<{ known: boolean }>(sql`
        SELECT EXISTS (SELECT 1 FROM app.oauth_session WHERE did = ${did})
            OR EXISTS (SELECT 1 FROM app.chat_account WHERE did = ${did}) AS known`);
      return row?.known === true;
    },
    /** Whether the account ever signed in here or has chat, signed out or not, until it is erased. */
    async knownHere(did: Did): Promise<boolean> {
      const [row] = await db.execute<{ known: boolean }>(sql`
        SELECT EXISTS (SELECT 1 FROM app.member WHERE did = ${did})
            OR EXISTS (SELECT 1 FROM app.chat_account WHERE did = ${did}) AS known`);
      return row?.known === true;
    },
  };
}
