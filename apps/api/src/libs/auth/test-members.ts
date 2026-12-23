// Test support: members with real sessions, for a test about what a signed-in caller may do rather than how they
// signed in (app-tests/sign-in.integration.test.ts goes through the sign-in itself). The rows are the ones a sign-in
// leaves; the session is read back by the real Better Auth code as `backend_auth`.
import { createHash } from "node:crypto";
import { Secret } from "@unset-sh/server-kit";
import { makeSignature } from "better-auth/crypto";
import type { Did } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import type { AccountsPort } from "../../modules/account/contracts.ts";
import { createLogger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import type { TestPostgres } from "../postgres/test-database.ts";
import { createAccounts } from "./accounts.ts";
import { createAuth, createAuthDatabase, createSessions, type Sessions } from "./index.ts";

const SECRET = "s".repeat(48);

export async function startTestMembers(
  postgres: TestPostgres,
  database: string,
  webOrigin: string,
): Promise<{
  readonly sessions: Sessions;
  /** Deletes the caller's user and sessions; what an erasure clears before them is not this support's. */
  readonly accounts: AccountsPort;
  /** Signs `did` in as `asUser(did)` on one more browser, a member from the first, and gives the bearer token web would hold for it. */
  signIn(did: Did): Promise<string>;
  close(): Promise<void>;
}> {
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 4,
    connectTimeoutS: 5,
  });
  const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
  const auth = createAuth({
    database: authDatabase,
    secret: new Secret(SECRET),
    webOrigin,
    grant: {} as Grant,
    facts: { recordProfileOwner: () => Promise.resolve(), recordAccountOwner: () => Promise.resolve() },
    erase: () => Promise.resolve(),
    returned: () => Promise.resolve(),
    deleting: () => Promise.resolve(false),
    clientMetadataFetch: () => Promise.resolve(new Response(null, { status: 404 })),
    log,
  });
  return {
    sessions: createSessions(auth, {
      serializeErasure: (_did, work) => work(),
      askEmail: () => Promise.resolve("unknown_scope"),
      disconnectAgents: () => Promise.resolve(),
      log,
    }),
    accounts: createAccounts(auth, log, (_did, work) => work(new AbortController().signal)),
    async signIn(did) {
      const email = `${createHash("sha256").update(did).digest("hex")}@did.invalid`;
      const token = `token-${crypto.randomUUID()}`;
      await postgres.sql(
        database,
        `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())
           ON CONFLICT (did) DO NOTHING;
         WITH u AS (
           INSERT INTO auth."user" (id, name, email, "emailVerified")
             VALUES ('${asUser(did).userId}', '', '${email}', false)
             ON CONFLICT (email) DO UPDATE SET email = excluded.email RETURNING id
         ), a AS (
           INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") SELECT '${did}', 'atproto', id, now() FROM u
             ON CONFLICT ("providerId", "accountId") DO NOTHING
         )
         INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
           SELECT now() + interval '1 day', '${token}', now(), id, '${did}' FROM u`,
      );
      return `${token}.${await makeSignature(token, SECRET)}`;
    },
    close: authDatabase.close,
  };
}
