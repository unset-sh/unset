// Better Auth's connection to Postgres: its own Bun.sql pool under Drizzle (drizzle-orm/bun-sql), which Better Auth's
// Drizzle adapter writes through, for Better Auth's own tables only. Backend's own tables use the other pools. It logs
// in as `backend_auth`, whose search_path is empty (migration 0002), so it sets `auth` for its own sessions; the schema
// (@unset-sh/db/auth-schema) qualifies the tables with `auth` as well.
import { drizzle } from "drizzle-orm/bun-sql";
import type { Logger } from "../../shared/log/index.ts";
import type { Connection } from "../postgres/config.ts";
import { createPool } from "../postgres/pool.ts";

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
  const pool = createPool({
    connection: options.connection,
    service: "backend-auth",
    max: options.max,
    connectTimeoutS: options.connectTimeoutS,
    // UTC as well as the role's own setting (migration 20261130032811); a session left in another zone shifts decoded times.
    settings: { search_path: "auth", TimeZone: "UTC" },
  });
  return {
    db: drizzle({ client: pool }),
    ready: async () => {
      try {
        await pool`SELECT 1`;
        return true;
      } catch {
        return false;
      }
    },
    close: () => pool.close(),
  };
}
