// The hourly sweep of agents' tokens on a migrated database, as the API's own role: what is past its expiry goes, and
// whatever an agent can still use stays.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { createAgentTokenSweep, createAuthDatabase } from "./index.ts";
import { silent } from "../postgres/test-log.ts";

let postgres: TestPostgres;
let database: string;
let close: () => Promise<void>;
let sweep: () => Promise<number>;
const admin = (sql: string) => postgres.sql(database, sql);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 1,
    connectTimeoutS: 5,
    log: silent,
  });
  close = authDatabase.close;
  sweep = createAgentTokenSweep(authDatabase);
  await admin(`INSERT INTO auth."user" (name, email, "emailVerified")
    VALUES ('a', '${"a".repeat(64)}@did.invalid', false)`);
  await admin(`INSERT INTO auth."oauthClient" ("clientId", "redirectUris") VALUES ('agent', '{}')`);
});
afterAll(async () => {
  await close?.();
  await postgres?.stop();
});
beforeEach(() => admin(`DELETE FROM auth."oauthAccessToken"; DELETE FROM auth."oauthRefreshToken"`));

const refresh = (token: string, expires: string, revoked = "NULL") =>
  admin(`INSERT INTO auth."oauthRefreshToken" (token, "clientId", "userId", scopes, "expiresAt", revoked)
    SELECT '${token}', 'agent', id, '{}', now() + interval '${expires}', ${revoked} FROM auth."user"`);
const access = (token: string, expires: string, from?: string) =>
  admin(`INSERT INTO auth."oauthAccessToken" (token, "clientId", scopes, "expiresAt", "refreshId")
    VALUES ('${token}', 'agent', '{}', now() + interval '${expires}',
      (SELECT id FROM auth."oauthRefreshToken" WHERE token = '${from ?? ""}'))`);
const left = () =>
  admin(`SELECT string_agg(token, ' ' ORDER BY token) FROM
    (SELECT token FROM auth."oauthAccessToken" UNION ALL SELECT token FROM auth."oauthRefreshToken") AS tokens`);

test("deletes tokens past their expiry and keeps the valid ones", async () => {
  await refresh("refresh-old", "-1 second");
  await refresh("refresh-valid", "1 hour");
  await access("access-old", "-1 second");
  await access("access-valid", "1 hour");
  expect(await sweep()).toBe(2);
  expect(await left()).toContain("access-valid refresh-valid");
  expect(await left()).not.toContain("old");
  expect(await sweep()).toBe(0);
});

test("keeps a revoked refresh token until it expires, so its reuse is still noticed", async () => {
  await refresh("revoked", "1 hour", "now()");
  expect(await sweep()).toBe(0);
  expect(await left()).toContain("revoked");
});

test("an expired refresh token waits for the valid access token it gave out", async () => {
  await refresh("parent", "-1 second");
  await access("child", "1 hour", "parent");
  expect(await sweep()).toBe(0);
  expect(await left()).toContain("child parent");
  await admin(`UPDATE auth."oauthAccessToken" SET "expiresAt" = now() - interval '1 second'`);
  expect(await sweep()).toBe(2);
  expect(await left()).not.toContain("parent");
});
