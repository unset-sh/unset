// Better Auth's own connection to Postgres, as the separate `backend_auth` login, shared as `authDatabase`.
import { Elysia } from "elysia";
import type { PostgresConfig } from "@unset-sh/server-kit";
import type { BackendConfig } from "../../config.ts";
import type { Logger } from "../../shared/log/index.ts";
import { connectionOf } from "../postgres/config.ts";
import { type AuthDatabase, createAuthDatabase } from "./database.ts";

type AuthDatabaseConfig = PostgresConfig &
  Pick<BackendConfig, "PG_AUTH_USER" | "PG_AUTH_PASSWORD" | "PG_AUTH_POOL_MAX" | "PG_CONNECT_TIMEOUT_S">;

export function createAuthConnection(config: AuthDatabaseConfig, log: Logger): AuthDatabase {
  return createAuthDatabase({
    connection: { ...connectionOf(config), username: config.PG_AUTH_USER, password: config.PG_AUTH_PASSWORD.reveal() },
    max: config.PG_AUTH_POOL_MAX,
    connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
    log,
  });
}

/** Routes get the readiness probe only: the pool's options hold the backend_auth password. */
export const authDatabase = (database: AuthDatabase) =>
  new Elysia({ name: "libs.auth-database" }).decorate("authDatabase", { ready: database.ready });
