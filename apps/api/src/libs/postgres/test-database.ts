// The API's test databases: packages/db's, plus a pool made as the API makes its own.
import {
  type RuntimeRole,
  startTestPostgres as startPostgres,
  type TestPostgres as Postgres,
} from "@unset-sh/db/test-database";
import { createPool, type Pool } from "./pool.ts";
import { silent } from "./test-log.ts";

/** Where the migrations are, for a test that runs them itself. */
export { MIGRATIONS } from "@unset-sh/db/migrate";

export type TestPostgres = Postgres & {
  /** A pool on `database` as a runtime role, as its process connects; `stop` closes it. */
  readonly connectAs: (database: string, role: RuntimeRole, max?: number) => Promise<Pool>;
};

export async function startTestPostgres(): Promise<TestPostgres> {
  const postgres = await startPostgres();
  const pools: Pool[] = [];
  return {
    ...postgres,
    connectAs: async (database, role, max = 4) => {
      const connection = await postgres.connectionAs(database, role);
      const pool = createPool({ connection, service: "test", max, connectTimeoutS: 5, log: silent });
      pools.push(pool);
      return pool;
    },
    stop: async () => {
      for (const pool of pools) await pool.close();
      await postgres.stop();
    },
  };
}
