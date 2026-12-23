// Members as a sign-up leaves them in Better Auth's tables, for tests of what is written only while an account is there
// (packages/db migration account_leaving).
import { createHash } from "node:crypto";

type Run = (sql: string) => Promise<string>;

/** Signs `dids` up through `run`, which runs SQL as an administrator; answers their Better Auth user ids, in order. */
export async function signUp(run: Run, ...dids: readonly string[]): Promise<string[]> {
  const users = dids.map((did) => ({ did, userId: crypto.randomUUID() }));
  await signUpAs(run, ...users);
  return users.map(({ userId }) => userId);
}

/** The same with the user ids given (shared/identity/test-user.ts `asUser`). */
export async function signUpAs(run: Run, ...users: readonly { did: string; userId: string }[]): Promise<void> {
  const email = (did: string) => `${createHash("sha256").update(did).digest("hex")}@did.invalid`;
  await run(`
    INSERT INTO auth."user" (id, name, email, "emailVerified")
      VALUES ${users.map(({ did, userId }) => `('${userId}', '', '${email(did)}', false)`).join(", ")};
    INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
      VALUES ${users.map(({ did, userId }) => `('${did}', 'atproto', '${userId}', now())`).join(", ")}`);
}
