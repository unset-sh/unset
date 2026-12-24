// Every migration staging has not had, at once, on a filled database of the release that runs there: they apply, no row
// is lost, and how long they take and hold others up is printed. By hand, with PGHOST naming a disposable Postgres:
//   bun test ./packages/db/src/staging-move.check.ts
// MEMBERS is how many members the database has (2000); each has 100 cards, 50 notices and 3 plugins.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createMigrateLogger } from "./migrate-log.ts";
import { MIGRATIONS, migrate } from "./migrate.ts";
import { adminConnection, startTestPostgres, type TestPostgres } from "./test-database.ts";

/** The first migration the release that runs on staging does not have. */
const FIRST_NEW = "20261222082110_ledger_read";
const MEMBERS = Number(process.env["MEMBERS"] ?? 2000);
let postgres: TestPostgres;
let old: string;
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

/** Made-up members. The number in a DID is written with the letters a DID may hold. */
const FILL = `
  CREATE TEMP TABLE m AS
    SELECT n, gen_random_uuid() AS "user", 'did:plc:' || rpad(translate(n::text, '0189', 'abcd'), 24, 'z') AS did
      FROM generate_series(1, ${MEMBERS}) n;
  INSERT INTO auth."user" (id, name, email, "emailVerified", "updatedAt")
    SELECT "user", '', encode(sha256(did::bytea), 'hex') || '@did.invalid', false, now() FROM m;
  INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") SELECT did, 'atproto', "user", now() FROM m;
  INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at)
    SELECT did, 's1.k1.' || repeat('x', 3000), 'k1', now() FROM m;
  INSERT INTO auth.session ("expiresAt", token, "updatedAt", "userId", did)
    SELECT now() + interval '7 days', 'token-' || n || '-' || i, now(), "user", did FROM m, generate_series(1, 2) i;
  INSERT INTO app.chat_account (did, localpart, state) SELECT did, lpad(n::text, 24, '0'), 'ready' FROM m;
  INSERT INTO app.notification (user_id, reason) SELECT "user", 'new_follower' FROM m, generate_series(1, 50);
  INSERT INTO app.plugin_installation (did, plugin, enabled, operations, updated_at)
    SELECT did, 'plugin-' || i, true, '["sh.unset.plugin.event.hourly", "sh.unset.actor.profile"]', now()
      FROM m, generate_series(1, 3) i;
  INSERT INTO app.graph_due (did) SELECT did FROM m;
  INSERT INTO app.group_grant (key, group_did, member_did, sealed, client_kid, updated_at)
    SELECT g.did || ' ' || m.did, g.did, m.did, 's1.k1.x', 'k1', now() FROM m, (SELECT did FROM m WHERE n = 1) g;
  INSERT INTO app.erased_member (did) SELECT 'did:plc:' || rpad(translate(n::text, '0189', 'abcd'), 24, 'y') FROM m;
  INSERT INTO appview.account (did, handle, active, status) SELECT did, 'm' || n || '.example', true, 'active' FROM m;
  INSERT INTO appview.page_change (did) SELECT did FROM m;
  INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
    SELECT did, 'sh.unset.card', 'r' || i, 'cid', 'rev', jsonb_build_object('text', repeat('x', 400))
      FROM m, generate_series(1, 100) i;
  INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
    SELECT did, 'sh.unset.actor.page', 'self', 'cid', 'rev', '{"visibility": "signed-in"}' FROM m;
`;

/** Rows in every table the old release has, in the order of their names. */
const countAll = async (database: string, tables: readonly string[]) =>
  Object.fromEntries(
    await Promise.all(
      tables.map(async (table) => [table, Number(await postgres.sql(database, `SELECT count(*) FROM ${table}`))]),
    ),
  ) as Record<string, number>;

test("every waiting migration applies at once and no row goes", async () => {
  const database = await postgres.migratedDatabase(old);
  const filling = adminConnection(database);
  await filling.unsafe(FILL);
  await filling.unsafe("VACUUM ANALYZE");
  await filling.close();
  const tables = (
    await postgres.sql(
      database,
      `SELECT format('%I.%I', schemaname, tablename) FROM pg_tables
        WHERE schemaname NOT IN ('pg_catalog', 'information_schema', 'drizzle') ORDER BY 1`,
    )
  ).split("\n");
  const before = await countAll(database, tables);
  const size = await postgres.sql(database, "SELECT pg_size_pretty(pg_database_size(current_database()))");

  // Someone who reads and writes meanwhile, though the site is closed on the day: the longest they wait.
  const visitor = adminConnection(database);
  let [longest, done] = [0, false];
  const visits = (async () => {
    while (!done) {
      const asked = performance.now();
      await visitor.unsafe(`SELECT count(*) FROM (SELECT 1 FROM appview.page_change LIMIT 1) a, (SELECT 1 FROM app.graph_due LIMIT 1) b;
        UPDATE auth.session SET "updatedAt" = now() WHERE token = 'token-1-1'`);
      longest = Math.max(longest, performance.now() - asked);
      await Bun.sleep(5);
    }
  })();
  const started = performance.now();
  const connection = { hostname: postgres.host, port: postgres.port, database, tls: false as const };
  const result = await migrate({
    connection: { ...connection, username: "migrator", password: postgres.migratorPassword },
    ...MIGRATIONS,
    log: createMigrateLogger({ service: "migrate", commit: "0".repeat(40), env: "test", write: () => undefined }),
    retryDelaysMs: [],
  });
  const took = Math.round(performance.now() - started);
  done = true;
  await visits;
  await visitor.close();

  if (!result.ok) throw new Error(result.reason);
  process.stdout.write(
    `migrations: ${result.applied.length} on ${size} (${MEMBERS} members) in ${took} ms; longest wait of a visitor ${Math.round(longest)} ms\n`,
  );
  expect(result.applied[0]).toBe(FIRST_NEW);
  expect(await countAll(database, tables)).toEqual(before);
  // The three that carry old rows over.
  expect(await postgres.sql(database, "SELECT count(*) FROM app.profile_level WHERE visibility = 'signed-in'")).toBe(
    String(MEMBERS),
  );
  expect(
    await postgres.sql(
      database,
      `SELECT count(*) FROM app.plugin_installation WHERE operations ? 'sh.unset.plugin.event.hourly'`,
    ),
  ).toBe("0");
  expect(await postgres.sql(database, "SELECT count(DISTINCT version) FROM app.graph_due")).toBe(String(MEMBERS));
}, 600_000);
