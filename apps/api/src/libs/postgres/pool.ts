// A Bun SQL pool for one Postgres login: Bun.sql, every option set, so Bun never falls back to a PG*
// environment variable. Queries go through Drizzle (packages/db `createDb`), which binds each value as a parameter; Bun
// sends parameters as text, so a raw query casts where the column needs a type.
import { SQL } from "bun";
import type { Logger } from "../../shared/log/index.ts";
import type { Connection } from "./config.ts";
import { observed } from "./refusals.ts";

export type Pool = SQL;

export type PoolOptions = {
  readonly connection: Connection;
  /** Who is connecting, for `pg_stat_activity`; never a person or a secret. */
  readonly service: string;
  readonly max: number;
  /** Seconds; Bun.sql reads 0 as "wait forever", so the config refuses it. */
  readonly connectTimeoutS: number;
  /** Runtime parameters set at connect, such as `search_path`. */
  readonly settings?: Readonly<Record<string, string>>;
  /** Told of each statement Postgres refuses, since its own log may leave them out. */
  readonly log?: Pick<Logger, "warn">;
};

export function createPool(options: PoolOptions): Pool {
  const { log } = options;
  const pool = new SQL({
    adapter: "postgres",
    ...options.connection,
    max: options.max,
    connectionTimeout: options.connectTimeoutS,
    idleTimeout: 30,
    maxLifetime: 0,
    connection: { ...options.settings, application_name: options.service },
  });
  if (log === undefined) return pool;
  return observed(pool, ({ sqlstate, constraint }) =>
    log.warn("database.refused", { sqlstate, ...(constraint === undefined ? {} : { constraint }) }),
  );
}

/** How a pool is asked, for the adapters that hold no table of the app's own (libs/auth, libs/tap). */
export { createDb, type Db, ping, sqlstateOf } from "@unset-sh/db";
