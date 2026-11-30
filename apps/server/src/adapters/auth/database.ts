// Better Auth's pool, logged in as `backend_auth`. Migration 0003 leaves that role's search_path empty, so the
// pool sets `auth`. The Drizzle tables qualify the schema as well.
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { Logger } from "../../shared/log/index.ts";
import type { Connection } from "../postgres/config.ts";

export type AuthDatabase = {
  readonly db: ReturnType<typeof drizzle>;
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
    ssl: connection.tls === false ? false : { ...connection.tls },
    max: options.max,
    connectionTimeoutMillis: options.connectTimeoutS * 1000,
    idleTimeoutMillis: 30_000,
    application_name: "backend-auth",
    options: "-c search_path=auth",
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
