// The API's Postgres pools, built once from the configuration (src/main.ts) and shared through ./plugin.ts.
import { ping } from "@unset-sh/db";
import type { BackendConfig } from "../../config.ts";
import { connectionOf } from "./config.ts";
import type { PostgresConfig } from "@unset-sh/server-kit";
import { createPool, type Pool } from "./pool.ts";

type PoolConfig = PostgresConfig & Pick<BackendConfig, "PG_POOL_MAX" | "LOCK_POOL_MAX" | "PG_CONNECT_TIMEOUT_S">;

/**
 * The main pool, the pool that leases are asked for on, and one small pool for each kind of work that holds a connection
 * with its lock: such work may wait on other servers and take another lock, so no two kinds share one.
 */
export function createDatabase(config: PoolConfig) {
  const connection = connectionOf(config);
  const pool = (service: string, max: number) =>
    createPool({ connection, service, max, connectTimeoutS: config.PG_CONNECT_TIMEOUT_S });
  const main = pool("backend", config.PG_POOL_MAX);
  const pools = {
    pool: main,
    // Short queries only (work-lease.ts), so any number of members can hold a lease at once. Nothing may keep one of its
    // connections: every page save and token read waits behind it.
    lockPool: pool("backend-lock", config.LOCK_POOL_MAX),
    settingsLockPool: pool("settings-lock", 2),
    bookmarkLockPool: pool("bookmark-lock", 2),
    // Taken by a plugin removal inside its install lock.
    pluginDataLockPool: pool("plugin-data-lock", 2),
    pluginInstallLockPool: pool("plugin-install-lock", 2),
    // Held for a whole account deletion, which takes the plugin data lock.
    deletionLockPool: pool("deletion-lock", 2),
    // A member's ways to confirm, in this database only.
    confirmationLockPool: pool("confirmation-lock", 2),
    // Held across calls to the chat server.
    chatLockPool: pool("chat-lock", 2),
  } satisfies Record<string, Pool>;
  /** Whether the main pool can run a query now; never throws. */
  const ready = () =>
    ping(main).then(
      () => true,
      () => false,
    );
  return { ...pools, ready };
}

export type Database = ReturnType<typeof createDatabase>;
