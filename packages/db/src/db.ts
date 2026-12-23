import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { SQL } from "bun";

/** A Bun.sql client; each app makes its own, with its own role and limits. */
export type Pool = SQL;

/** The one way to ask unset's database. A failed statement's error quotes its text, never its values: those are members'. */
export function createDb(pool: Pool) {
  return drizzle({ client: pool, paramsInErrors: false });
}

export type Db = ReturnType<typeof createDb>;
/**
 * What `db.transaction` hands its callback. A transaction the server refused stored nothing. One whose connection was
 * lost may have been stored, since the answer to its COMMIT is lost too, so its outcome is unknown. That holds with
 * SQLSTATE 57P01 as well: a server shut down while it waits for a replica has already committed.
 */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * The Postgres SQLSTATE of a failed statement, never its message (which can quote row values). Bun.sql puts the server's
 * code in `errno` and its own `ERR_POSTGRES_*` name in `code` (docs/runtime/sql.mdx, "Error Handling"). Drizzle wraps
 * that error as the `cause` of its own, except for a COMMIT the server refuses.
 */
export function sqlstateOf(error: unknown): string | undefined {
  if (error instanceof Error && !(error instanceof SQL.PostgresError) && error.cause !== undefined)
    return sqlstateOf(error.cause);
  const errno = error instanceof SQL.PostgresError ? (error as { errno?: unknown }).errno : undefined;
  return typeof errno === "string" && /^[0-9A-Z]{5}$/.test(errno) ? errno : undefined;
}

type Built = { sql: string; params: unknown[] };
/** One made with the builder, or `db.execute` of a raw one that was not awaited. */
type Statement = { toSQL(): Built } | { getQuery(): Built };

/**
 * Runs a Drizzle statement through `pool.unsafe`, for a query that must be cancelled while it runs: what Drizzle returns
 * has no `cancel`. Drizzle's own row mapping does not run, so `T` is the caller's
 * claim, not a check: rows come back with database column names (a selected key `clientKid` is `client_kid`) and
 * Bun.sql's own decoding (a `timestamptz` is a `Date`, which is why the schema declares `mode: "date"`; drizzle-orm
 * 1.0.0-rc.6 refuses the string mode on this driver). db-compile.integration.test.ts pins both.
 */
export function compile<T>(pool: Pool, statement: Statement): PromiseLike<T> & { cancel(): unknown } {
  const built = "toSQL" in statement ? statement.toSQL() : statement.getQuery();
  return pool.unsafe(built.sql, built.params);
}

export function ping(pool: Pool): Promise<unknown> {
  return createDb(pool).execute(sql`select 1`);
}
