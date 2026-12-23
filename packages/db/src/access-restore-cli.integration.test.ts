// What a restored database lets nobody do any more (access-restore-cli.ts), and what the backup's own login may read,
// against real Postgres. Fails, never skips, without one.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { ENDED, endAccess } from "./access-restore-cli.ts";
import { adminConnection, startTestPostgres, type TestPostgres } from "./test-database.ts";

const DID = `did:plc:${"a".repeat(24)}`;
let postgres: TestPostgres;
let database: string;
let admin: SQL;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  admin = adminConnection(database);
});
afterAll(async () => {
  await admin?.close();
  await postgres?.stop();
});

/** Tables that let nobody in and give nobody access, or that a backup cannot settle: the K3s README names those. */
const STAYS = [
  "app.access_ended app.chat_account app.chat_jti app.chat_session_end app.discoverability app.erased_member",
  "app.erasure_pending app.graph_due app.group_grant_end app.member_trust app.notification app.notification_account_seen",
  "app.notification_choices app.notification_event app.notification_session_seen app.page_narrowing app.page_unpublished",
  "app.picture_hash app.plugin_deletion app.plugin_installation app.plugin_restore app.plugin_switch app.profile_level",
  "app.work_lease auth.account auth.jwks auth.oauthClient auth.oauthClientAssertion auth.oauthClientResource auth.oauthResource auth.passkey",
  "auth.twoFactor auth.user door.jti door.passkey door.prf_salt door.retired_passkey",
].flatMap((line) => line.split(" "));

test("every table that could let somebody in is either emptied by a restore or known to stay", async () => {
  const rows = (await admin`SELECT schemaname || '.' || tablename AS name FROM pg_tables
    WHERE schemaname IN ('app', 'auth', 'door') ORDER BY 1`) as { name: string }[];
  const known = [...ENDED.map((each) => each.replaceAll('"', "")), ...STAYS];
  expect(rows.map(({ name }) => name).toSorted()).toEqual(known.toSorted());
});

test("a restore ends every session, confirmation and agent's consent, keeps the member, and may run again", async () => {
  await admin.unsafe(`
    INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('Alice', '${"a".repeat(64)}@did.invalid', false);
    INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") SELECT '${DID}', 'atproto', id, now() FROM auth."user";
    INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${DID}', 's1.k1.x', 'k1', now());
    INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did) SELECT now() + interval '1 day', 'token', now(), id, '${DID}' FROM auth."user";
    INSERT INTO auth.verification (identifier, value, "expiresAt") VALUES ('x', 'y', now() + interval '1 day');
    INSERT INTO auth."oauthClient" ("clientId", "redirectUris") VALUES ('agent', '{}');
    INSERT INTO auth."oauthConsent" ("clientId", "userId", scopes) SELECT 'agent', id, '{}' FROM auth."user";
    INSERT INTO auth."oauthRefreshToken" (token, "clientId", "sessionId", "userId", scopes) SELECT 'r', 'agent', s.id, u.id, '{}' FROM auth."user" u, auth.session s;
    INSERT INTO auth."oauthAccessToken" (token, "clientId", "userId", "refreshId", scopes) SELECT 'a', 'agent', "userId", id, '{}' FROM auth."oauthRefreshToken";`);
  expect(await endAccess(admin)).toEqual({ sessions: 1, consents: 1 });
  expect(await endAccess(admin)).toEqual({ sessions: 0, consents: 0 });
  for (const table of ENDED)
    expect(await admin.unsafe(`SELECT count(*)::int AS n FROM ${table}`), table).toEqual([{ n: 0 }] as never);
  expect(await postgres.sql(database, `SELECT name FROM auth."user"`)).toBe("Alice");
  // The chat door hears of it, as of any session that ends.
  expect(await postgres.sql(database, "SELECT count(*) FROM app.chat_session_end")).toBe("1");
});

test("the backup's own login reads whose account is deleted, and nothing else", async () => {
  const reader = new SQL({
    adapter: "postgres",
    ...(await postgres.connectionAs(database, "deletion_reader")),
    max: 1,
  });
  const answer = (statement: string) =>
    reader.unsafe(statement).then(
      () => "allowed",
      (error: unknown) => (error as { errno?: unknown }).errno,
    );
  try {
    expect(await answer("SELECT did, erased_at FROM app.erased_member")).toBe("allowed");
    expect(await answer("SELECT did FROM app.erasure_pending WHERE kind = 'deletion'")).toBe("allowed");
    for (const refused of [
      "SELECT * FROM app.erasure_pending",
      "DELETE FROM app.erased_member",
      "SELECT did FROM app.oauth_session",
      `SELECT id FROM auth."user"`,
      "SELECT did FROM appview.record",
    ])
      expect(await answer(refused), refused).toBe("42501");
  } finally {
    await reader.close();
  }
});
