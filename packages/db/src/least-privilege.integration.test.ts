// Who may change the schema: only `migrator`. Each runtime role connects as its process does and is refused, by the
// command and by Postgres itself.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { MIGRATIONS, migrate } from "./migrate.ts";
import { createMigrateLogger } from "./migrate-log.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
});
afterAll(() => postgres.stop());

const ROLES = ["backend", "backend_auth", "door", "indexer"] as const;
const LEDGER = "drizzle.__drizzle_migrations";
const CHANGES = [
  ["creates a schema", "CREATE SCHEMA intruder"],
  ["creates a table", "CREATE TABLE app.intruder (id int)"],
  ["alters a table", "ALTER TABLE app.erased_member ADD COLUMN intruder int"],
  ["drops a table", "DROP TABLE app.erased_member"],
  ["records a migration", `INSERT INTO ${LEDGER} (hash, created_at) VALUES ('x', 1)`],
  ["rewrites a recorded migration", `UPDATE ${LEDGER} SET hash = 'x'`],
  ["forgets a migration", `DELETE FROM ${LEDGER}`],
  ["becomes migrator", "SET ROLE migrator"],
] as const;

describe.each(ROLES)("%s", (role) => {
  test("is refused by the migration command", async () => {
    const log = createMigrateLogger({
      service: "migrate",
      commit: "0".repeat(40),
      env: "test",
      write: () => undefined,
    });
    const connection = await postgres.connectionAs(database, role);
    expect(await migrate({ connection, ...MIGRATIONS, log, retryDelaysMs: [] })).toMatchObject({
      ok: false,
      exit: 1,
      reason: "not_migrator",
    });
  });

  test.each(CHANGES)("is refused by Postgres when it %s", async (_what, statement) => {
    const client = new SQL({ adapter: "postgres", ...(await postgres.connectionAs(database, role)), max: 1 });
    try {
      const refused: unknown = await client.unsafe(statement).then(
        () => "allowed",
        (error: unknown) => (error as { errno?: unknown }).errno,
      );
      expect(refused).toBe("42501");
    } finally {
      await client.close();
    }
  });
});

test("migrator is no superuser and holds only LOGIN and CREATEROLE", async () => {
  expect(
    await postgres.sql(
      database,
      `SELECT rolcanlogin, rolcreaterole, rolsuper, rolcreatedb, rolreplication, rolbypassrls
         FROM pg_roles WHERE rolname = 'migrator'`,
    ),
  ).toBe("t|t|f|f|f|f");
});
