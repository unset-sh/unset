// The routes that show, prove and change a member's ways to confirm, on the migrated database, Better Auth and a mail
// server, for the tests of those rules. Everything else of the API fails the test if called.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { Secret } from "@unset-sh/server-kit";
import { internalApi } from "../app.ts";
import type { Grant } from "../libs/atproto/oauth/grant.ts";
import { createCodeAttempts } from "../libs/auth/code-attempts.ts";
import { createConfirmations } from "../libs/auth/confirmations.ts";
import { createDeletionRequests } from "../libs/auth/deletion-requests.ts";
import { createFactorNotices } from "../libs/auth/factor-notices.ts";
import { createAuth, createAuthDatabase, createSessions } from "../libs/auth/index.ts";
import { createPasskeys } from "../libs/auth/passkeys.ts";
import { createSmtpMailer } from "../libs/mail/index.ts";
import type { Connection } from "../libs/postgres/config.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import { createPool } from "../libs/postgres/pool.ts";
import { silent } from "../libs/postgres/test-log.ts";
import { createNotifications } from "../modules/notifications/service.ts";
import type { Did } from "../shared/identity/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";

const FACTOR_SECRET = "s".repeat(48);
export const FACTOR_DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

/** Runs one statement on the test's database as the superuser, as `TestPostgres.sql` does. */
export type Admin = (sql: string) => Promise<string>;

/** Makes the member, the database's only one, with no way to confirm and no session yet; their user id. */
export async function newMember(admin: Admin): Promise<string> {
  await admin(
    `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${FACTOR_DID}', 's1.k1.x', 'k1', now())`,
  );
  const userId = await admin(
    `INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('m', '${createHash("sha256").update(FACTOR_DID).digest("hex")}@did.invalid', false) RETURNING id`,
  );
  await admin(`INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
    VALUES ('${FACTOR_DID}', 'atproto', '${userId}', now())`);
  return userId;
}

/** A session of the member's that began `agoS` seconds ago and that its browser has used: its token. */
export async function newSession(admin: Admin, agoS = 0): Promise<string> {
  const token = randomUUID();
  await admin(`INSERT INTO auth."session" ("createdAt", "expiresAt", token, "updatedAt", "userId", did, arrived)
    SELECT now() - interval '${agoS} seconds', now() + interval '1 day', '${token}', now(), id, '${FACTOR_DID}', true
    FROM auth."user"`);
  return token;
}

/** A session's token as Better Auth signs it, which is what web sends. */
export const signed = (token: string) =>
  `${token}.${createHmac("sha256", FACTOR_SECRET).update(token).digest("base64")}`;

export type FactorApiPlan = {
  /** As `backend_auth`, and as `backend`. */
  readonly auth: Connection;
  readonly backend: Connection;
  readonly smtpPort: number;
  readonly webOrigin: string;
};

export function createFactorApi(
  { auth: authConnection, backend, smtpPort, webOrigin }: FactorApiPlan,
  /** `aroundNotice` runs each write to the inbox, and may fail before or after it; `write` gets the log's lines. */
  {
    aroundNotice = (insert) => insert(),
    write,
  }: { aroundNotice?: (insert: () => Promise<void>) => Promise<void>; write?: (line: string) => void } = {},
) {
  const authDatabase = createAuthDatabase({ connection: authConnection, max: 4, connectTimeoutS: 5, log: silent });
  const pool = createPool({ connection: backend, service: "test", max: 4, connectTimeoutS: 5, log: silent });
  const log = createLogger({
    service: "backend",
    commit: "0".repeat(40),
    env: "test",
    write: write ?? (() => undefined),
  });
  const auth = createAuth({
    database: authDatabase,
    secret: new Secret(FACTOR_SECRET),
    webOrigin,
    grant: {} as Grant,
    erase: () => Promise.resolve(),
    returned: () => Promise.resolve(),
    deleting: () => Promise.resolve(false),
    clientMetadataFetch: () => Promise.resolve(new Response(null, { status: 404 })),
    log,
  });
  const sendMail = createSmtpMailer({
    server: { host: "127.0.0.1", port: smtpPort, tls: "none" },
    from: "Unset <noreply@unset.example>",
    timeoutMs: 5_000,
  });
  const store = createNotificationStore(pool);
  const changes = {
    alone: <T>(member: string, work: (stillHeld: () => Promise<boolean>) => Promise<T>) =>
      withAdvisoryLock({ pool, log }, LockNamespace.confirmationMethods, member, work),
    tell: createFactorNotices({
      insert: (member, notification) => aroundNotice(() => store.insert(member, notification, undefined)),
      sendMail,
      webOrigin,
      log,
    }),
  };
  const sessions = createSessions(auth, {
    askEmail: () => Promise.resolve("confirmed"),
    disconnectAgents: () => Promise.resolve(),
    serializeErasure: (_did, work) => work(),
    log,
  });
  const passkeys = createPasskeys(auth, changes);
  const confirmations = createConfirmations(auth, sendMail, createCodeAttempts(authDatabase), changes);
  const deletionRequests = createDeletionRequests(auth, {
    announce: () => Promise.resolve(),
    sendMail,
    mailFailed: () => undefined,
    warningOwed: () => undefined,
    alone: (member, work) =>
      withAdvisoryLock({ pool, log }, LockNamespace.deletionRequest, member, () => work(new AbortController().signal)),
    aloneWithWays: changes.alone,
    leaving: () => Promise.resolve(false),
  });
  const api = internalApi(
    testDeps({
      sessions: {
        current: () => Promise.resolve({ did: FACTOR_DID, expiresAt: new Date() }),
        list: (headers) => sessions.list(headers),
      },
      authorizer: { may: () => Promise.resolve("allow" as const) },
      profiles: { get: () => Promise.resolve({ ok: false, reason: "pds_unreachable" }) },
      passkeys,
      confirmations,
      // What asks for a confirmation and is no change to the ways to confirm: it does nothing here once it is let through.
      // With the records to go too, a deletion begins and stops there.
      accounts: {
        delete: async (_headers, clear, claim) => {
          if (clear === undefined) return "ok";
          await claim.commit();
          return "records_failed";
        },
      },
      deletionRequests,
      exportOf: () => Promise.resolve("no_session"),
      notifications: createNotifications(
        store,
        (headers) => sessions.viewer(headers),
        () => Promise.resolve({ status: "unavailable" }),
        () => Promise.resolve(true),
      ),
    }),
  );
  return {
    api,
    auth,
    passkeys,
    confirmations,
    close: async () => {
      await authDatabase.close();
      await pool.close();
    },
  };
}
