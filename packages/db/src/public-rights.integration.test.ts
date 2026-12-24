// Every way a database comes to be takes the advisory locks from the logins that need none.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLOSE_RIGHTS, CLOSE_SPARE_DATABASES, LARGE_OBJECT_FUNCTIONS, LOCK_FUNCTIONS } from "./public-rights.ts";
import { MIGRATIONS } from "./migrate.ts";
import { createMigrateLogger } from "./migrate-log.ts";
import { migrationsDir } from "./migrations-dir.ts";
import { schemaState } from "./schema-state.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const deploy = join(import.meta.dirname, "../../../deploy");
const read = (file: string) => readFileSync(join(deploy, file), "utf8");
/** One space for any run of white space, so a statement may be folded over lines. */
const flat = (text: string) => text.replace(/\s+/g, " ");

let postgres: TestPostgres;
beforeAll(async () => {
  postgres = await startTestPostgres();
});
afterAll(() => postgres.stop(), 60_000);

test("the CloudNativePG cluster does it in the template, before the database is made from it", () => {
  const manifest = Bun.YAML.parse(read("services/postgres/kubernetes.yaml")) as {
    spec: { bootstrap: { initdb: { postInitTemplateSQL: string[] } } };
  };
  expect(manifest.spec.bootstrap.initdb.postInitTemplateSQL.map(flat)).toEqual([
    ...CLOSE_RIGHTS,
    CLOSE_SPARE_DATABASES,
  ]);
});

test("the Compose init script does it in the template, before the database is made from it", () => {
  const script = flat(read("environments/staging/postgres/init-app.sh"));
  const template = script.slice(script.indexOf("\\connect template1"), script.indexOf("\\connect postgres"));
  expect(template).toBe(
    `\\connect template1 ${[...CLOSE_RIGHTS, CLOSE_SPARE_DATABASES].map((statement) => `${statement}; `).join("")}`,
  );
  expect(script.indexOf("\\connect postgres")).toBeLessThan(script.indexOf("CREATE DATABASE unset"));
});

test("a database that was made without it is closed by one file, while its processes keep their locks", async () => {
  const database = await postgres.migratedDatabase();
  // As Postgres makes it: everyone may, and the migration's own grants came to nothing.
  await postgres.sql(database, `REVOKE ALL ON FUNCTION ${LOCK_FUNCTIONS.join(", ")} FROM migrator CASCADE`);
  await postgres.sql(
    database,
    `GRANT EXECUTE ON FUNCTION ${[...LOCK_FUNCTIONS, ...LARGE_OBJECT_FUNCTIONS].join(", ")} TO PUBLIC`,
  );
  const state = async () =>
    schemaState({ connection: await postgres.connectionAs(database, "backend"), retryDelaysMs: [] });
  expect(await state()).toHaveProperty("openRights");
  const file = read("services/postgres/close-public-rights.sql");
  await postgres.sql(database, file);
  expect(await state()).toEqual({ ok: true, ahead: 0 });
  // Running it again changes nothing.
  await postgres.sql(database, file);
  expect(await state()).toEqual({ ok: true, ahead: 0 });
});

test("the same file run before the migration that grants the locks leaves the database closed after it", async () => {
  const older = mkdtempSync(join(tmpdir(), "unset-older-release-"));
  try {
    cpSync(migrationsDir, older, { recursive: true });
    for (const name of readdirSync(older).filter((folder) => folder >= "20261223175001")) {
      if (/^\d{14}_/.test(name)) rmSync(join(older, name), { recursive: true });
    }
    const database = await postgres.migratedDatabase(older);
    await postgres.sql(database, `REVOKE ALL ON FUNCTION ${LOCK_FUNCTIONS.join(", ")} FROM migrator CASCADE`);
    await postgres.sql(database, `GRANT EXECUTE ON FUNCTION ${LOCK_FUNCTIONS.join(", ")} TO PUBLIC`);
    await postgres.sql(database, read("services/postgres/close-public-rights.sql"));
    const connection = { ...(await postgres.connectionAs(database, "backend")), username: "migrator" };
    const log = createMigrateLogger({
      service: "migrate",
      commit: "0".repeat(40),
      env: "test",
      write: () => undefined,
    });
    expect(
      // In the helper's turn: the migrations change roles that every test file on this server shares.
      await postgres.migrate({
        connection: { ...connection, password: postgres.migratorPassword },
        ...MIGRATIONS,
        log,
      }),
    ).toMatchObject({ ok: true });
    const state = await schemaState({
      connection: await postgres.connectionAs(database, "backend"),
      retryDelaysMs: [],
    });
    expect(state).toEqual({ ok: true, ahead: 0 });
  } finally {
    rmSync(older, { recursive: true, force: true });
  }
});

test("no login may use a large object, and the superuser's dump still brings one along", async () => {
  const database = await postgres.migratedDatabase();
  const open = `SELECT string_agg(DISTINCT p.proname, ',') FROM pg_proc p, pg_roles r
     WHERE p.pronamespace = 'pg_catalog'::regnamespace AND p.proname ~ '^(lo_|loread$|lowrite$)'
       AND r.rolname IN ('migrator', 'backend', 'backend_auth', 'door', 'indexer', 'plugin_operator', 'deletion_reader')
       AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`;
  expect(await postgres.sql(database, open)).toBe("null");
  // What pg_dump and pg_restore call for one, as the superuser (PostgreSQL 18, src/bin/pg_dump/pg_dump.c dumpLOs).
  const id = await postgres.sql(database, "SELECT lo_from_bytea(0, 'kept')");
  expect(
    await postgres.sql(database, `BEGIN; SELECT encode(loread(lo_open(${id}, 262144), 10), 'escape'); COMMIT`),
  ).toContain("kept");
});
