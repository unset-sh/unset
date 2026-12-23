// Members as a sign-up leaves them in Better Auth's tables, for tests of what is written only while an account is there
// (packages/db migration account_leaving).
import { createHash } from "node:crypto";

/** Signs `dids` up through `run`, which runs SQL as an administrator; answers their Better Auth user ids, in order. */
export async function signUp(run: (sql: string) => Promise<string>, ...dids: readonly string[]): Promise<string[]> {
  const users = dids.map((did) => ({ did, id: crypto.randomUUID() }));
  const email = (did: string) => `${createHash("sha256").update(did).digest("hex")}@did.invalid`;
  await run(`
    INSERT INTO auth."user" (id, name, email, "emailVerified")
      VALUES ${users.map(({ did, id }) => `('${id}', '', '${email(did)}', false)`).join(", ")};
    INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
      VALUES ${users.map(({ did, id }) => `('${did}', 'atproto', '${id}', now())`).join(", ")}`);
  return users.map(({ id }) => id);
}
