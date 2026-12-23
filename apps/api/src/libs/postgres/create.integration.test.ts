import { afterAll, beforeAll, expect, test } from "bun:test";
import { createDatabase } from "./create.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { silent } from "./test-log.ts";

let postgres: TestPostgres;
let database: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
}, 60_000);
afterAll(() => postgres?.stop());

async function api() {
  const { hostname, port, username, password } = await postgres.connectionAs(database, "backend");
  return createDatabase(
    {
      PG_HOST: hostname,
      PG_PORT: port,
      PG_DATABASE: database,
      PG_USER: username,
      PG_PASSWORD: { reveal: () => password },
      PG_SSLMODE: "disable",
      PG_POOL_MAX: 7,
      LOCK_POOL_MAX: 3,
      PG_CONNECT_TIMEOUT_S: 5,
    } as Parameters<typeof createDatabase>[0],
    silent,
  );
}

test("a new copy is not ready while others leave it too few connections, and is once they are gone", async () => {
  const { ready, ...pools } = await api();
  const own = Object.values(pools).reduce((sum, pool) => sum + (pool.options.max ?? 0), 0);
  const limit = Number(await postgres.sql(database, "SELECT rolconnlimit FROM pg_roles WHERE rolname = 'backend'"));
  const others = await postgres.connectAs(database, "backend", limit - own + 1);
  const held = await Promise.all(Array.from({ length: limit - own + 1 }, () => others.reserve()));
  // One query would be answered: all but one of its connections are there.
  await pools.pool`SELECT 1`;
  expect(await ready()).toBe(false);
  for (const each of held) void each.release();
  await others.close();
  // Postgres counts a connection for a moment longer than its client has it, so a copy is asked again, as its probe does.
  const until = performance.now() + 10_000;
  let isReady = await ready();
  while (!isReady && performance.now() < until) {
    await Bun.sleep(50);
    isReady = await ready();
  }
  expect(isReady).toBe(true);
  for (const pool of Object.values(pools)) await pool.close();
}, 30_000);
