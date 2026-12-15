// Better Auth's connection to Postgres: a `pg` pool under Drizzle (drizzle-orm/node-postgres), which Better
// Auth's Drizzle adapter writes through, for Better Auth's own tables only. Backend's own tables stay on Bun.sql. The
// pool logs in as `backend_auth`, whose search_path is empty (migration 0002), so it sets `auth` for its own sessions;
// the generated schema (@unset-sh/db/auth-schema) qualifies the tables with `auth` as well.
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { Logger } from "../../shared/log/index.ts";
import type { Connection } from "../postgres/config.ts";

export type AuthDatabase = {
  readonly db: ReturnType<typeof drizzle>;
  /** Whether a connection can be had and answers now; never throws. */
  readonly ready: () => Promise<boolean>;
  readonly close: () => Promise<void>;
};

export type AuthDatabaseOptions = {
  readonly connection: Connection;
  readonly max: number;
  readonly connectTimeoutS: number;
  readonly log: Logger;
};

export function createAuthDatabase(options: AuthDatabaseOptions): AuthDatabase {
  const { connection } = options;
  const pool = new pg.Pool({
    host: connection.hostname,
    port: connection.port,
    database: connection.database,
    user: connection.username,
    password: connection.password,
    // verify-full or nothing, as for Bun.sql (config.ts connectionOf): node:tls checks the chain and the host name.
    ssl: connection.tls === false ? false : { ...connection.tls },
    max: options.max,
    connectionTimeoutMillis: options.connectTimeoutS * 1000,
    idleTimeoutMillis: 30_000,
    application_name: "backend-auth",
    // UTC as well as the role's own setting (migration 20261130032811); a session left in another zone shifts decoded times.
    options: "-c search_path=auth -c TimeZone=UTC",
  });
  // An idle client's connection error is emitted on the pool; unheard, it would end the process (pg-pool 3, README
  // "error"). The pool drops that client and the next query takes a new one. The class name only, never the message.
  pool.on("error", (error) => options.log.warn("auth.database_error", { kind: error.name || "Error" }));
  return {
    db: drizzle({ client: pool }),
    ready: async () => {
      try {
        await pool.query("SELECT 1");
        return true;
      } catch {
        return false;
      }
    },
    close: () => pool.end(),
  };
}
