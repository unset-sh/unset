// The API's Postgres pools, built once from the configuration (src/main.ts) and shared through ./plugin.ts.
import { ping } from "@unset-sh/db";
import type { BackendConfig } from "../../config.ts";
import { connectionOf } from "./config.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { PostgresConfig } from "@unset-sh/server-kit";
import { createPool, opensInFull, type Pool } from "./pool.ts";

type PoolConfig = PostgresConfig & Pick<BackendConfig, "PG_POOL_MAX" | "LOCK_POOL_MAX" | "PG_CONNECT_TIMEOUT_S">;

/**
 * The main pool, the pool that leases are asked for on, and small pools for work that holds a connection with its lock
 * (docs/decisions/0026 says which does). Such work may wait on other servers and take another lock, so a lock taken
 * inside another never shares its pool.
 */
export function createDatabase(config: PoolConfig, log: Pick<Logger, "warn">) {
  const connection = connectionOf(config);
  const pool = (service: string, max: number) =>
    createPool({ connection, service, max, connectTimeoutS: config.PG_CONNECT_TIMEOUT_S, log });
  const main = pool("backend", config.PG_POOL_MAX);
  const pools = {
    pool: main,
    // Short queries only (work-lease.ts), so any number of members can hold a lease at once. Nothing may keep one of its
    // connections: every page save and token read waits behind it.
    lockPool: pool("backend-lock", config.LOCK_POOL_MAX),
    // A sign-in from its callback to its session, and whatever ends a grant. Renewals take only the lease inside it.
    signInLockPool: pool("sign-in-lock", 3),
    // Taken inside a sign-in's lock.
    erasureLockPool: pool("erasure-lock", 2),
    // Whom a member follows, admits or blocks. A block takes the chat lock inside it, and a notice the preferences one.
    graphLockPool: pool("graph-lock", 3),
    // Other work on a member's server, which takes no lock inside its own: bookmarks, community tabs, preferences, pages
    // whose writes carry no fence. And the graph job, which visits two members at once: the other two places are always
    // left for the preferences its notices read.
    memberServerLockPool: pool("member-server-lock", 4),
    // Whole account deletions and plugin installs, which take locks from the other pools.
    outerLockPool: pool("outer-lock", 2),
    // In our own stores only, so soon over: what plugins keep, and a member's ways to confirm.
    ownStoreLockPool: pool("own-store-lock", 2),
    // Held across calls to the chat server.
    chatLockPool: pool("chat-lock", 1),
  } satisfies Record<string, Pool>;
  const inFull = opensInFull(Object.values(pools));
  /**
   * Whether the main pool can run a query now; never throws. Not before every pool could be opened in full once: beside
   * copies that still hold their connections, a new one waits until they are gone.
   */
  const ready = () =>
    inFull()
      .then(() => ping(main))
      .then(
        () => true,
        () => false,
      );
  return { ...pools, ready };
}

export type Database = ReturnType<typeof createDatabase>;
