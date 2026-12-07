// Communities' accounts (migration 20261207053535_community_account), as `backend`. The password is sealed to its row,
// so a dump or a value moved to another row opens nothing.
import type { Sealer } from "@unset-sh/seal";
import type { Did } from "../../domains/identity/index.ts";
import type { Pool } from "./pool.ts";
import { sealedContext } from "./sealed-columns.ts";

export type CommunityAccounts = ReturnType<typeof createCommunityAccounts>;

export function createCommunityAccounts(pool: Pool, sealer: Sealer) {
  const context = (did: Did) => sealedContext("app.community_account.password", did);
  return {
    async insert(did: Did, password: string): Promise<void> {
      const sealed = sealer.seal(new TextEncoder().encode(password), context(did));
      await pool`INSERT INTO app.community_account (did, password) VALUES (${did}, ${sealed})`;
    },
    async has(did: Did): Promise<boolean> {
      const rows = (await pool`SELECT 1 FROM app.community_account WHERE did = ${did}`) as unknown[];
      return rows.length > 0;
    },
    /** The account's password, or null when unset holds no such community. Throws when the seal does not open. */
    async password(did: Did): Promise<string | null> {
      const [row] = (await pool`SELECT password FROM app.community_account WHERE did = ${did}`) as {
        password: string;
      }[];
      return row === undefined ? null : new TextDecoder().decode(sealer.unseal(row.password, context(did)));
    },
  };
}
