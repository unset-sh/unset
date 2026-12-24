// Several test runs on one Postgres: roles belong to the whole server, so the runs meet there.
import { expect, test } from "bun:test";
import { SQL } from "bun";
import { startTestPostgres } from "./test-database.ts";

test("runs that start together on one Postgres each get their migrated databases", async () => {
  const runs = await Promise.all([startTestPostgres(), startTestPostgres()]);
  try {
    const databases = await Promise.all(runs.flatMap((run) => [run.migratedDatabase(), run.migratedDatabase()]));
    expect(new Set(databases).size).toBe(4);
  } finally {
    await Promise.all(runs.map((run) => run.stop()));
  }
}, 60_000);

test("a run that starts later leaves an earlier one its sign-in", async () => {
  const [first, second] = [await startTestPostgres(), await startTestPostgres()];
  try {
    const database = await first.migratedDatabase();
    const before = await first.connectionAs(database, "indexer");
    const after = await second.connectionAs(database, "indexer");
    expect(after.password).toBe(before.password);
    const pool = new SQL({ adapter: "postgres", ...before, max: 1 });
    expect(await pool`SELECT current_user AS name`).toEqual([{ name: "indexer" }]);
    await pool.close();
    expect(second.migratorPassword).toBe(first.migratorPassword);
  } finally {
    await Promise.all([first.stop(), second.stop()]);
  }
}, 60_000);
