import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createDatabase } from "./create.ts";
import { createPool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { silent } from "./test-log.ts";

let postgres: TestPostgres;
let database: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
}, 60_000);
afterAll(() => postgres?.stop());

/** A login with a connection limit of its own: filling `backend`'s would keep the test files beside this one out. */
async function loginOfItsOwn(limit: number) {
  const [username, password] = [`t_${randomBytes(8).toString("hex")}`, randomBytes(16).toString("hex")];
  await postgres.sql(
    database,
    `CREATE ROLE ${username} LOGIN PASSWORD '${password}' CONNECTION LIMIT ${limit} IN ROLE backend`,
  );
  return { hostname: postgres.host, port: postgres.port, database, username, password, tls: false as const };
}

function api({ hostname, port, username, password }: Awaited<ReturnType<typeof loginOfItsOwn>>) {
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
  const limit = 32;
  const login = await loginOfItsOwn(limit);
  const { ready, ...pools } = api(login);
  const own = Object.values(pools).reduce((sum, pool) => sum + (pool.options.max ?? 0), 0);
  const others = createPool({
    connection: login,
    service: "test",
    max: limit - own + 1,
    connectTimeoutS: 5,
    log: silent,
  });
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
  await postgres.sql(database, `DROP ROLE ${login.username}`);
}, 30_000);
