// Every way a database comes to be takes the advisory locks from the logins that need none.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLOSE_LOCKS, CLOSE_SPARE_DATABASES, LOCK_FUNCTIONS } from "./advisory-locks.ts";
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
  expect(manifest.spec.bootstrap.initdb.postInitTemplateSQL.map(flat)).toEqual([...CLOSE_LOCKS, CLOSE_SPARE_DATABASES]);
});

test("the Compose init script does it in the template, before the database is made from it", () => {
  const script = flat(read("environments/staging/postgres/init-app.sh"));
  const template = script.slice(script.indexOf("\\connect template1"), script.indexOf("\\connect postgres"));
  expect(template).toBe(
    `\\connect template1 ${[...CLOSE_LOCKS, CLOSE_SPARE_DATABASES].map((statement) => `${statement}; `).join("")}`,
  );
  expect(script.indexOf("\\connect postgres")).toBeLessThan(script.indexOf("CREATE DATABASE unset"));
});

test("a database that was made without it is closed by one file, while its processes keep their locks", async () => {
  const database = await postgres.migratedDatabase();
  // As Postgres makes it: everyone may, and the migration's own grants came to nothing.
  await postgres.sql(database, `REVOKE ALL ON FUNCTION ${LOCK_FUNCTIONS.join(", ")} FROM migrator CASCADE`);
  await postgres.sql(database, `GRANT EXECUTE ON FUNCTION ${LOCK_FUNCTIONS.join(", ")} TO PUBLIC`);
  const state = async () =>
    schemaState({ connection: await postgres.connectionAs(database, "backend"), retryDelaysMs: [] });
  expect(await state()).toHaveProperty("openLocks");
  const file = read("services/postgres/close-advisory-locks.sql");
  await postgres.sql(database, file);
  expect(await state()).toEqual({ ok: true, ahead: 0 });
  // Running it again changes nothing.
  await postgres.sql(database, file);
  expect(await state()).toEqual({ ok: true, ahead: 0 });
});
