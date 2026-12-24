// Two requests at once cannot both spend one step-up confirmation, on one auth instance and on two with their own
// database pools (two API replicas), against the migrated database.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { Secret } from "@unset-sh/server-kit";
import { makeSignature } from "better-auth/crypto";
import type { Did } from "../../shared/identity/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { confirmedBy, stepUpKey } from "./better-auth.ts";
import { takeConfirmation } from "./confirmations.ts";
import { createAuth, createAuthDatabase } from "./index.ts";
import { silent } from "../postgres/test-log.ts";

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
const WEB = "http://127.0.0.1:5173";
const SECRET = "s".repeat(48);
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const ROUNDS = 10;

let postgres: TestPostgres;
let database: string;
const closers: Array<() => Promise<void>> = [];
let first: ReturnType<typeof createAuth>;
let second: ReturnType<typeof createAuth>;
let headers: Headers;
let sessionId: string;
let userId: string;
const admin = (sql: string) => postgres.sql(database, sql);

async function replica(): Promise<ReturnType<typeof createAuth>> {
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 4,
    connectTimeoutS: 5,
    log: silent,
  });
  closers.push(authDatabase.close);
  return createAuth({
    database: authDatabase,
    secret: new Secret(SECRET),
    webOrigin: WEB,
    grant: {} as Grant,
    erase: async () => undefined,
    returned: async () => undefined,
    deleting: async () => false,
    clientMetadataFetch: async () => new Response(null, { status: 404 }),
    log,
  });
}

async function member(did: Did, name: string): Promise<Headers> {
  const email = createHash("sha256").update(did).digest("hex");
  await admin(
    `INSERT INTO auth."user" (name, email, "emailVerified", "securityEmailVerifiedAt")
     VALUES ('${name}', '${email}@did.invalid', false, now())`,
  );
  await admin(`INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
    SELECT '${did}', 'atproto', id, now() FROM auth."user" WHERE name = '${name}'`);
  await admin(
    `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())`,
  );
  const token = `token-${name}`;
  await admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did, arrived)
    SELECT now() + interval '1 day', '${token}', now(), id, '${did}', true FROM auth."user" WHERE name = '${name}'`);
  const row = (await admin(`SELECT id, "userId" FROM auth."session" WHERE token = '${token}'`)).split("|");
  sessionId = row[0] ?? "";
  userId = row[1] ?? "";
  return new Headers({ authorization: `Bearer ${token}.${await makeSignature(token, SECRET)}` });
}

/** The member's passkey and authenticator app. */
const ways = { passkey: randomUUID(), authenticator: randomUUID() };
async function confirm(method: "passkey" | "authenticator"): Promise<void> {
  await admin(`DELETE FROM auth.verification WHERE identifier = '${stepUpKey(sessionId)}'`);
  await admin(`INSERT INTO auth.verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
    VALUES (gen_random_uuid(), '${stepUpKey(sessionId)}', '${confirmedBy(userId, { method, id: ways[method] })}', now() + interval '5 minutes', now(), now())`);
}

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  first = await replica();
  second = await replica();
  headers = await member(DID, "a");
  await admin(`INSERT INTO auth.passkey (id, "publicKey", "userId", "credentialID", counter, "deviceType", "backedUp")
    VALUES ('${ways.passkey}', 'k', '${userId}', 'c', 0, 'singleDevice', false)`);
  await admin(`INSERT INTO auth."twoFactor" (id, secret, "backupCodes", "userId", verified)
    VALUES ('${ways.authenticator}', 's', 'c', '${userId}', true)`);
});

afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
  await postgres?.stop();
});

/** Without the member's lock: one confirmation is spent once even then. */
const take = (auth: ReturnType<typeof createAuth>) =>
  takeConfirmation(auth, { alone: (_member, work) => work(async () => true), tell: () => Promise.resolve() }, headers);

async function race(
  left: ReturnType<typeof createAuth>,
  right: ReturnType<typeof createAuth>,
  method: "passkey" | "authenticator",
) {
  for (let round = 0; round < ROUNDS; round++) {
    await confirm(method);
    const results = await Promise.all([take(left), take(right)]);
    expect(results.filter((result) => result === null)).toHaveLength(1);
    expect(results.filter((result) => result === "passkey_required")).toHaveLength(1);
  }
}

test("two simultaneous requests on one auth instance spend a passkey confirmation once", async () => {
  await race(first, first, "passkey");
});

test("two simultaneous requests on one auth instance spend a code confirmation once", async () => {
  await race(first, first, "authenticator");
});

test("two simultaneous requests on two replicas spend a passkey confirmation once", async () => {
  await race(first, second, "passkey");
});

test("two simultaneous requests on two replicas spend a code confirmation once", async () => {
  await race(first, second, "authenticator");
});

test("a spent confirmation is not there for the next request", async () => {
  await confirm("passkey");
  expect(await take(first)).toBeNull();
  expect(await take(second)).toBe("passkey_required");
});
