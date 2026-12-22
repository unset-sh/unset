// A deadline against real Postgres: the driver's cancel() must end the statement on the server and leave the pool's
// only connection usable. The unit test beside this one shows the same rules on a fake query.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { StoreError } from "../../shared/store-error.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { untilAbort } from "./until-abort.ts";

let postgres: TestPostgres;
let database: string;
let pool: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend", 1);
});
afterAll(() => postgres.stop());

const sleeping = () =>
  postgres.sql(
    database,
    `SELECT count(*) FROM pg_stat_activity
     WHERE datname = current_database() AND state = 'active' AND query LIKE 'SELECT pg_sleep(1.5)%'`,
  );

/** Resolves once `count` such statements run on the server; the test's own timeout ends a wait that never does. */
async function untilSleeping(count: string): Promise<void> {
  while ((await sleeping()) !== count) await Bun.sleep(10);
}

describe("untilAbort on Postgres", () => {
  test("stops a running statement on the server when its deadline fires", async () => {
    const controller = new AbortController();
    const failure = untilAbort<unknown>(pool`SELECT pg_sleep(1.5)`, controller.signal).catch((e: unknown) => e);
    await untilSleeping("1");

    const aborted = performance.now();
    controller.abort();
    const error: unknown = await failure;

    expect(error).toBeInstanceOf(StoreError);
    expect((error as StoreError).code).toBe("store.deadline");
    await untilSleeping("0");
    expect(performance.now() - aborted).toBeLessThan(1_000);
  });

  test("leaves the pool's only connection usable after a cancelled statement", async () => {
    const controller = new AbortController();
    const failure = untilAbort<unknown>(pool`SELECT pg_sleep(1.5)`, controller.signal).catch((e: unknown) => e);
    await untilSleeping("1");
    controller.abort();
    await failure;

    const rows: unknown[] = await pool`SELECT 7::int AS answer`;
    expect(rows[0]).toEqual({ answer: 7 });
  });

  test("never sends a statement whose deadline fired first", async () => {
    const error: unknown = await untilAbort<unknown>(
      pool`SELECT set_config('unset.sent', 'yes', false)`,
      AbortSignal.abort(),
    ).catch((e: unknown) => e);

    expect((error as StoreError).code).toBe("store.deadline");
    const rows: unknown[] = await pool`SELECT current_setting('unset.sent', true) AS sent`;
    expect(rows[0]).toEqual({ sent: null });
  });
});
