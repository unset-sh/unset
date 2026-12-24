// What a restored database lets nobody do any more (access-restore-cli.ts), and what the backup's own login may read,
// against real Postgres. Fails, never skips, without one.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { ENDED, endAccess, STAYS } from "./access-restore-cli.ts";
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

test("every table that could let somebody in is either emptied by a restore or known to stay", async () => {
  const rows = (await admin`SELECT schemaname || '.' || tablename AS name FROM pg_tables
    WHERE schemaname IN ('app', 'auth', 'door') ORDER BY 1`) as { name: string }[];
  const known = [...ENDED, ...STAYS];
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
    expect(await admin`SELECT count(*)::int AS n FROM ${admin(table)}`, table).toEqual([{ n: 0 }] as never);
  expect(await postgres.sql(database, `SELECT name FROM auth."user"`)).toBe("Alice");
  // The chat door hears of it, as of any session that ends.
  expect(await postgres.sql(database, "SELECT count(*) FROM app.chat_session_end")).toBe("1");
});

test("a restore keeps that a deletion has begun and what it left, and nothing that lets it go on", async () => {
  const later = await postgres.migratedDatabase();
  const there = adminConnection(later);
  const [asked, begun, id] = [
    "2026-12-01T10:00:00.000Z",
    "2026-12-05T10:00:00.000Z",
    "0f0e0d0c-0000-4000-8000-000000000001",
  ];
  const ways = "a".repeat(64);
  try {
    await there.unsafe(`INSERT INTO auth.verification (identifier, value, "expiresAt") VALUES
      ('account-delete-request:waits', '${asked} ${id}', now() + interval '1 day'),
      ('account-delete-request:signed-in', '${asked} ${id} begun ${begun} ${ways}', '9999-12-31'),
      ('account-delete-request:asked-again', '${asked} ${id} begun ${begun} asked', '9999-12-31'),
      ('account-delete-request:confirmed', '${asked} ${id} begun ${begun} confirmed', '9999-12-31'),
      ('records-left:confirmed', 'left', '9999-12-31'),
      ('passkey-step-up:s', 'u passkey for account_deletion', now() + interval '5 minutes'),
      ('email-code:s', '{}', now() + interval '10 minutes'),
      ('another begun row', '${asked} ${id} begun ${begun} ${ways}', '9999-12-31')`);
    const kept = () =>
      postgres.sql(
        later,
        `SELECT identifier, value, "expiresAt" > now() + interval '100 years' FROM auth.verification ORDER BY 1`,
      );
    const left = [
      ...["asked-again", "confirmed", "signed-in"].map(
        (user) => `account-delete-request:${user}|${asked} ${id} begun ${begun} confirmed|t`,
      ),
      "records-left:confirmed|left|t",
    ].join("\n");
    await endAccess(there);
    expect(await kept()).toBe(left);
    await endAccess(there);
    expect(await kept()).toBe(left);
  } finally {
    await there.close();
  }
});

test("a grant a restore ends waits, as it is stored, to be ended at the server that gave it", async () => {
  const jwe = `eyJhIjoxfQ..${"A".repeat(16)}.AAAA.${"A".repeat(22)}`;
  const group = `did:plc:${"g".repeat(24)}`;
  await admin.unsafe(`
    INSERT INTO app.oauth_session (did, sealed, jwe, client_kid, updated_at) VALUES ('${DID}', 's1.k1.x', '${jwe}', 'k1', now());
    INSERT INTO app.group_grant (key, member_did, group_did, sealed, jwe, client_kid, updated_at)
      VALUES ('${group} ${DID}', '${DID}', '${group}', 's1.k1.x', '${jwe}', 'k1', now());
    INSERT INTO app.replaced_grant (id, did, jwe, replaced_at) VALUES (gen_random_uuid(), '${DID}', '${jwe}', now() - interval '30 days');
    INSERT INTO app.group_grant_end (id, jwe, expires_at, attempts)
      VALUES (gen_random_uuid(), '${jwe}', now() - interval '30 days', 5)`);
  await endAccess(admin);
  const day = "interval '23 hours'";
  // Those that waited at the backup have their whole time again, or an old backup would drop them untried.
  expect(
    await admin.unsafe(
      `SELECT did, jwe, stored_jwe, replaced_at > now() - ${day} AS fresh FROM app.replaced_grant ORDER BY jwe`,
    ),
  ).toEqual([
    { did: DID, jwe, stored_jwe: null, fresh: true },
    { did: DID, jwe: null, stored_jwe: jwe, fresh: true },
  ] as never);
  expect(
    await admin.unsafe(
      `SELECT jwe, sealed_as, attempts, expires_at > now() + ${day} AS fresh FROM app.group_grant_end ORDER BY sealed_as`,
    ),
  ).toEqual([
    { jwe, sealed_as: `${group} ${DID}`, attempts: 0, fresh: true },
    { jwe, sealed_as: null, attempts: 0, fresh: true },
  ] as never);
  for (const table of ["app.oauth_session", "app.group_grant"])
    expect(await postgres.sql(database, `SELECT count(*) FROM ${table}`)).toBe("0");
});

test("an older backup may lack tables and columns, but one with a table nobody sorted is not opened", async () => {
  const older = await postgres.migratedDatabase();
  const there = adminConnection(older);
  try {
    await there.unsafe(`DROP TABLE door.push; DROP TABLE app.replaced_grant;
      ALTER TABLE app.group_grant_end DROP COLUMN sealed_as;
      INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${DID}', 's1.k1.x', 'k1', now())`);
    expect(await endAccess(there)).toEqual({ sessions: 0, consents: 0 });
    expect(await postgres.sql(older, "SELECT count(*) FROM app.oauth_session")).toBe("0");
    await there.unsafe("CREATE TABLE auth.other_session (token text)");
    await expect(endAccess(there)).rejects.toThrow("auth.other_session");
  } finally {
    await there.close();
  }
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
