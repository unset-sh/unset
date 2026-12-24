// Members as a sign-up leaves them in Better Auth's tables, the terms agreed to, for tests of what is written only while an account is there
// (packages/db migration account_leaving).
import { createHash } from "node:crypto";

import type { Admission } from "./oauth-stores.ts";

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
    INSERT INTO auth."user" (id, name, email, "emailVerified", "legalAcceptedAt")
      VALUES ${users.map(({ did, userId }) => `('${userId}', '', '${email(did)}', false, now())`).join(", ")};
    INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
      VALUES ${users.map(({ did, userId }) => `('${did}', 'atproto', '${userId}', now())`).join(", ")}`);
}

/**
 * Every session there is has had its first use, as by the browser it was made for (auth/sign-in-attempts.ts `arrive`):
 * for a test whose sessions are not about browsers.
 */
export const usedSessions = (run: Run) => run(`UPDATE auth."session" SET arrived = true, browser = NULL`);

/** A new session of `did`, who is signed up, and what a sign-in that made it shows to store its grant. */
export async function signedInAs(run: Run, did: string): Promise<Admission> {
  const session = crypto.randomUUID();
  await run(`INSERT INTO auth."session" (id, "expiresAt", token, "updatedAt", "userId", did)
    SELECT '${session}', now() + interval '7 days', '${session}', now(), "userId", '${did}'
      FROM auth.account WHERE "accountId" = '${did}'`);
  return { browser: `sign-in-browser:${session}`, attempt: undefined, session };
}
