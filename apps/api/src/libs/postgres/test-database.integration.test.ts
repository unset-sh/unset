// The test database helper's `empty` against real Postgres: it clears every table outside the migration ledger and
// does nothing in a database with no tables.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startTestPostgres();
});
afterAll(() => postgres.stop());

test("empty clears every table but keeps the migration ledger", async () => {
  const database = await postgres.migratedDatabase();
  const ledger = await postgres.sql(database, "SELECT count(*) FROM drizzle.__drizzle_migrations");
  await postgres.sql(database, "CREATE TABLE app.scratch (id int)");
  await postgres.sql(database, "INSERT INTO app.scratch VALUES (1)");

  await postgres.empty(database);

  expect(await postgres.sql(database, "SELECT count(*) FROM app.scratch")).toBe("0");
  expect(await postgres.sql(database, "SELECT count(*) FROM drizzle.__drizzle_migrations")).toBe(ledger);
});

test("empty does nothing in a database without tables", async () => {
  const database = await postgres.createDatabase();

  await postgres.empty(database);

  expect(await postgres.sql(database, "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")).toBe("0");
});
