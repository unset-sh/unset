// The API's test databases: packages/db's, plus a pool made as the API makes its own.
import { endAccess } from "@unset-sh/db/access-restore";
import {
  adminConnection,
  type RuntimeRole,
  startTestPostgres as startPostgres,
  type TestPostgres as Postgres,
} from "@unset-sh/db/test-database";
import { createPool, type Pool } from "./pool.ts";
import { silent } from "./test-log.ts";

export type TestPostgres = Postgres & {
  /** A pool on `database` as a runtime role, as its process connects; `stop` closes it. */
  readonly connectAs: (database: string, role: RuntimeRole, max?: number) => Promise<Pool>;
};

/** Leaves `database` as a restore from a backup leaves it before anything serves. */
export async function asRestored(database: string): Promise<void> {
  const client = adminConnection(database);
  try {
    await endAccess(client);
  } finally {
    await client.close();
  }
}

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
