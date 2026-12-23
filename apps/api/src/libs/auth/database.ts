// Better Auth's connection to Postgres: its own Bun.sql pool under Drizzle (drizzle-orm/bun-sql), which Better Auth's
// Drizzle adapter writes through, for Better Auth's own tables only. Backend's own tables use the other pools. It logs
// in as `backend_auth`, whose search_path is empty (migration 0002), so it sets `auth` for its own sessions; the schema
// (@unset-sh/db/auth-schema) qualifies the tables with `auth` as well.
import type { Logger } from "../../shared/log/index.ts";
import type { Connection } from "../postgres/config.ts";
import { createDb, createPool, type Db, opensInFull, ping } from "../postgres/pool.ts";

export type AuthDatabase = {
  readonly db: Db;
  /** Whether a connection can be had and answers now; never throws. */
  readonly ready: () => Promise<boolean>;
  readonly close: () => Promise<void>;
};

export type AuthDatabaseOptions = {
  readonly connection: Connection;
  readonly max: number;
  readonly connectTimeoutS: number;
  readonly log?: Pick<Logger, "warn">;
};

export function createAuthDatabase(options: AuthDatabaseOptions): AuthDatabase {
  const pool = createPool({
    connection: options.connection,
    service: "backend-auth",
    max: options.max,
    connectTimeoutS: options.connectTimeoutS,
    ...(options.log === undefined ? {} : { log: options.log }),
    // UTC as well as the role's own setting (migration 20261130032811); a session left in another zone shifts decoded times.
    settings: { search_path: "auth", TimeZone: "UTC" },
  });
  const inFull = opensInFull([pool]);
  return {
    db: createDb(pool),
    // As the main database's (libs/postgres/create.ts).
    ready: async () => {
      try {
        await inFull();
        await ping(pool);
        return true;
      } catch {
        return false;
      }
    },
    close: () => pool.close(),
  };
}
