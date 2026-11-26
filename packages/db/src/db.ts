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

export function compile<T>(pool: Pool, statement: Statement): PromiseLike<T> & { cancel(): unknown } {
  const built = statement.toSQL();
  return pool.unsafe(built.sql, built.params);
}

export function ping(pool: Pool): Promise<unknown> {
  return createDb(pool).execute(sql`select 1`);
}
