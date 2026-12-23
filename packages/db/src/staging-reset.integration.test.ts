// The database part of the staging reset (deploy/environments/staging/reset/database.sql), on the schema of the release
// it is for. The file is psql's: `:end` is the one thing psql fills in.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MIGRATIONS } from "./migrate.ts";
import { adminConnection, startTestPostgres, type TestPostgres } from "./test-database.ts";

/** The first migration the release that runs on staging does not have. */
const FIRST_NEW = "20261222082110_ledger_read";
const RESET = readFileSync(join(import.meta.dir, "../../../deploy/environments/staging/reset/database.sql"), "utf8");
let postgres: TestPostgres;
let old: string;
let database: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  old = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync(MIGRATIONS.dir, old, {
    recursive: true,
    filter: (path) => !/^\d{14}_/.test(basename(path)) || basename(path) < FIRST_NEW,
  });
});
afterAll(async () => {
  rmSync(old, { recursive: true, force: true });
  await postgres?.stop();
});

const reset = async (end: "COMMIT" | "ROLLBACK", on = database) => {
  const client = adminConnection(on);
  try {
    await client.unsafe(RESET.replace(":end;", `${end};`));
  } finally {
    await client.close();
  }
};
const sql = (text: string) => postgres.sql(database, text);
const rows = async (table: string) => Number(await sql(`SELECT count(*) FROM ${table}`));

const MEMBERS = ["did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"];
beforeEach(async () => {
  database = await postgres.migratedDatabase(old);
  for (const [at, did] of MEMBERS.entries()) {
    const id = (kind: number) => `00000000-0000-4000-8000-00000000${kind}00${at}`;
    const user = id(1);
    await sql(`
      INSERT INTO auth."user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
        VALUES ('${user}', 'x', '${createHash("sha256").update(did).digest("hex")}@did.invalid', false, now(), now());
      INSERT INTO auth.account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt")
        VALUES ('${id(2)}', '${did}', 'atproto', '${user}', now(), now());
      INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now());
      INSERT INTO auth.session (id, "expiresAt", token, "createdAt", "updatedAt", "userId", did)
        VALUES ('${id(3)}', now() + interval '1 day', 'token-${at}', now(), now(), '${user}', '${did}');
      INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
        VALUES ('${did}', 'sh.unset.card', 'a', 'cid', 'rev', '{}');
      INSERT INTO app.chat_account (did, localpart, state) VALUES ('${did}', '${String(at).repeat(24)}', 'ready');`);
  }
  await sql(`INSERT INTO app.erased_member (did) VALUES ('did:plc:cccccccccccccccccccccccc')`);
});

test("counting changes nothing", async () => {
  await reset("ROLLBACK");
  expect([await rows('auth."user"'), await rows("auth.session"), await rows("appview.record")]).toEqual([2, 2, 2]);
  expect(await rows("app.chat_session_end")).toBe(0);
});

test("members and their rows go, each session signs its browser out of chat, and chat's own rows stay", async () => {
  const chat = await sql("SELECT * FROM app.chat_account ORDER BY did");
  const sessions = await sql("SELECT id FROM auth.session ORDER BY 1");
  await reset("COMMIT");
  for (const table of ['auth."user"', "auth.account", "auth.session", "app.oauth_session", "appview.record"])
    expect({ table, rows: await rows(table) }).toEqual({ table, rows: 0 });
  expect(await sql("SELECT session_id FROM app.chat_session_end ORDER BY 1")).toBe(sessions);
  expect(await sql("SELECT * FROM app.chat_account ORDER BY did")).toBe(chat);
  expect(await rows("app.erased_member")).toBe(1);
  // Again finds nothing to do.
  await reset("COMMIT");
});

test("it undoes itself when a row of chat's changed with it", async () => {
  await sql(`
    CREATE FUNCTION app.planted() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN DELETE FROM app.chat_account WHERE did = OLD."accountId"; RETURN NULL; END $$;
    CREATE TRIGGER planted AFTER DELETE ON auth.account FOR EACH ROW EXECUTE FUNCTION app.planted();`);
  await expect(reset("COMMIT")).rejects.toThrow("must stay as it was and did not: app.chat_account");
  expect([await rows("auth.account"), await rows("app.chat_account")]).toEqual([2, 2]);
});

test("it undoes itself when a session would end without its sign-out from chat", async () => {
  await sql(`ALTER TABLE auth.session DISABLE TRIGGER session_ended`);
  await expect(reset("COMMIT")).rejects.toThrow("without its sign-out from chat");
  expect(await rows("auth.session")).toBe(2);
});

test("it waits for a deletion a member asked for", async () => {
  await sql(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${MEMBERS[0]}', now(), 'deletion')`);
  await expect(reset("COMMIT")).rejects.toThrow("1 deletions a member asked for are not finished");
  expect(await rows("auth.session")).toBe(2);
});

test("it refuses the database of the release after the move", async () => {
  const later = await postgres.migratedDatabase();
  await expect(reset("COMMIT", later)).rejects.toThrow("tables this reset does not know: ");
});
