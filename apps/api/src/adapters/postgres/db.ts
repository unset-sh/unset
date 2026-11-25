import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import type { Pool } from "./pool.ts";

export function createDb(pool: Pool) {
  return drizzle({ client: pool });
}

export type Db = ReturnType<typeof createDb>;

type Statement = { toSQL(): { sql: string; params: unknown[] } };

export function compile<T>(pool: Pool, statement: Statement): PromiseLike<T> & { cancel(): unknown } {
  const built = statement.toSQL();
  return pool.unsafe(built.sql, built.params) as PromiseLike<T> & { cancel(): unknown };
}

export function ping(pool: Pool): Promise<unknown> {
  return createDb(pool).execute(sql`select 1`);
}
