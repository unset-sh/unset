// The member lookups against the migrated database: the security email a chat notice goes to (only one proven by the
// given time), when a member joined, and whether they have a passkey or a proven authenticator app.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createLogger } from "../../shared/log/index.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { createAuthDatabase } from "./database.ts";
import { createMemberEmail, createMemberJoined, createStrongSignIn } from "./member-user.ts";

const log = createLogger({
  service: "backend",
  commit: "0".repeat(40),
  env: "test",
  write: () => undefined,
});

let postgres: TestPostgres;
let database: string;
let close: () => Promise<void>;
let memberEmail: ReturnType<typeof createMemberEmail>;
let joined: ReturnType<typeof createMemberJoined>;
let strong: ReturnType<typeof createStrongSignIn>;
const admin = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log,
  });
  close = authDatabase.close;
  memberEmail = createMemberEmail(authDatabase);
  joined = createMemberJoined(authDatabase);
  strong = createStrongSignIn(authDatabase);
});

afterAll(async () => {
  await close?.();
  await postgres?.stop();
});

const userWith = async (n: number, email: string | null, verifiedAt: string | null) =>
  admin(`INSERT INTO auth."user" (name, email, "emailVerified", "securityEmail", "securityEmailVerifiedAt")
    VALUES ('', '${String(n).repeat(64)}@did.invalid', false, ${email === null ? "NULL" : `'${email}'`}, ${verifiedAt ?? "NULL"})
    RETURNING id`);

test("a security email proven before the cut-off is answered; one proven since, or never, is not", async () => {
  const dayAgo = new Date(Date.now() - 86_400_000);
  const old = await userWith(1, "old@example.test", "now() - interval '2 days'");
  const fresh = await userWith(2, "fresh@example.test", "now() - interval '1 hour'");
  const unproven = await userWith(3, "unproven@example.test", null);
  expect(await memberEmail(old, dayAgo)).toBe("old@example.test");
  expect(await memberEmail(fresh, dayAgo)).toBeNull();
  expect(await memberEmail(unproven, dayAgo)).toBeNull();
});

const memberWith = async (n: number, did: string, createdAt: string) => {
  const id = await admin(`INSERT INTO auth."user" (name, email, "emailVerified", "createdAt")
    VALUES ('', '${String(n).repeat(64)}@did.invalid', false, ${createdAt}) RETURNING id`);
  await admin(
    `INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") VALUES ('${did}', 'atproto', '${id}', now())`,
  );
  return id;
};

test("when a member joined is their user's creation; an account that never signed in has none", async () => {
  await memberWith(4, "did:plc:joinedjoinedjoinedjoined", "'2026-12-01T00:00:00Z'");
  expect(await joined("did:plc:joinedjoinedjoinedjoined")).toEqual(new Date("2026-12-01T00:00:00Z"));
  expect(await joined("did:plc:nevernevernevernevernever")).toBeNull();
});

test("a passkey or a proven authenticator app is a strong sign-in; an unproven app or neither is not", async () => {
  const withKey = await memberWith(5, "did:plc:keykeykeykeykeykeykeykey", "now()");
  await admin(`INSERT INTO auth.passkey ("publicKey", "userId", "credentialID", counter, "deviceType", "backedUp")
    VALUES ('k', '${withKey}', 'cred-5', 0, 'singleDevice', false)`);
  const withApp = await memberWith(6, "did:plc:appappappappappappappapp", "now()");
  await admin(
    `INSERT INTO auth."twoFactor" (secret, "backupCodes", "userId", verified) VALUES ('s', 'c', '${withApp}', true)`,
  );
  const unproven = await memberWith(7, "did:plc:halfhalfhalfhalfhalfhalf", "now()");
  await admin(
    `INSERT INTO auth."twoFactor" (secret, "backupCodes", "userId", verified) VALUES ('s', 'c', '${unproven}', false)`,
  );
  await memberWith(8, "did:plc:nonenonenonenonenonenone", "now()");
  expect(await strong("did:plc:keykeykeykeykeykeykeykey")).toBe(true);
  expect(await strong("did:plc:appappappappappappappapp")).toBe(true);
  expect(await strong("did:plc:halfhalfhalfhalfhalfhalf")).toBe(false);
  expect(await strong("did:plc:nonenonenonenonenonenone")).toBe(false);
  expect(await strong("did:plc:nevernevernevernevernever")).toBe(false);
});
