import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import type { SQL } from "bun";

/** A Bun.sql client (org-0015); each app makes its own, with its own role and limits. */
export type Pool = SQL;

export function createDb(pool: Pool) {
  return drizzle({ client: pool });
}

export type Db = ReturnType<typeof createDb>;

type Statement = { toSQL(): { sql: string; params: unknown[] } };

/**
 * Runs a Drizzle statement through `pool.unsafe`. Drizzle's own row mapping does not run, so `T` is the caller's
 * claim, not a check: rows come back with database column names (a selected key `clientKid` is `client_kid`) and
 * Bun.sql's own decoding (a `timestamptz` is a `Date`, which is why the schema declares `mode: "date"`; drizzle-orm
 * 1.0.0-rc.6 refuses the string mode on this driver). db-compile.integration.test.ts pins both.
 */
export function compile<T>(pool: Pool, statement: Statement): PromiseLike<T> & { cancel(): unknown } {
  const built = statement.toSQL();
  return pool.unsafe(built.sql, built.params);
}

export function ping(pool: Pool): Promise<unknown> {
  return createDb(pool).execute(sql`select 1`);
}
