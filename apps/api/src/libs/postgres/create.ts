// The API's Postgres pools, built once from the configuration (src/main.ts) and shared through ./plugin.ts.
import { ping } from "@unset-sh/db";
import type { BackendConfig } from "../../config.ts";
import { connectionOf } from "./config.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { PostgresConfig } from "@unset-sh/server-kit";
import { createPool, type Pool } from "./pool.ts";

type PoolConfig = PostgresConfig & Pick<BackendConfig, "PG_POOL_MAX" | "LOCK_POOL_MAX" | "PG_CONNECT_TIMEOUT_S">;

/** The main pool, the OAuth lock pool and one small pool for each lock taken while another pool's lock is held. */
export function createDatabase(config: PoolConfig, log: Pick<Logger, "warn">) {
  const connection = connectionOf(config);
  const pool = (service: string, max: number) =>
    createPool({ connection, service, max, connectTimeoutS: config.PG_CONNECT_TIMEOUT_S, log });
  const main = pool("backend", config.PG_POOL_MAX);
  const pools = {
    pool: main,
    lockPool: pool("backend-lock", config.LOCK_POOL_MAX),
    // A page save calls the PDS, which may take the OAuth lock from lockPool, while holding the page's lock. As many as
    // lockPool's default, so as many members can save at once as before it had its own.
    pageLockPool: pool("page-lock", 4),
    // The page job's, one for each page it has under way, so it never takes a save's.
    pageJobLockPool: pool("page-job-lock", 2),
    // Graph and notification-settings writes may restore OAuth while holding their lock.
    graphLockPool: pool("graph-lock", 2),
    // The graph job's, one for each member it visits at once, so it never takes a request's.
    graphJobLockPool: pool("graph-job-lock", 2),
    // Bookmark writes call the PDS, which may take the OAuth lock from lockPool, while holding their member lock.
    bookmarkLockPool: pool("bookmark-lock", 2),
    // unset's grants on communities are revoked while an erasure holds the member's OAuth lock from lockPool.
    groupLockPool: pool("group-lock", 2),
    // Held while a plugin's stored values are read and written, by an erasure inside the member's OAuth lock from
    // lockPool and by a plugin removal inside its install lock.
    pluginDataLockPool: pool("plugin-data-lock", 2),
    pluginInstallLockPool: pool("plugin-install-lock", 2),
    // The erasure lock is taken while a sign-in or the erasure retry holds the account's OAuth lock from lockPool.
    erasureLockPool: pool("erasure-lock", 2),
    // A request-path deletion holds its member lock across the PDS calls, which may take the OAuth lock from lockPool.
    deletionLockPool: pool("deletion-lock", 2),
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
