// Separate process: synchronizes private relationship state without a browser or inbox visit.
import { bootOrExit, exitOnConfigError, heartbeat, onProcessEvents, probeAnswer } from "@unset-sh/server-kit";
import { backendConfig } from "./config.ts";
import { STOP_WITHIN_MS } from "./libs/atproto/oauth/renewals.ts";
import { createAtprotoRuntime } from "./wiring/atproto-runtime.ts";
import { NOTIFIED_SWEEP_MS, runGraphWorker, UNNOTIFIED_SWEEP_MS } from "./server/jobs/graph-worker.ts";
import { createLogger, warnOnFailure } from "./shared/log/index.ts";
import { connectionOf } from "./libs/postgres/config.ts";
import { createPool } from "./libs/postgres/pool.ts";
import { requireSchema } from "./libs/postgres/require-schema.ts";
import { oauthSessionExists } from "./libs/postgres/oauth-stores.ts";
import { createAuthDatabase } from "./libs/auth/database.ts";
import { createMemberUser } from "./libs/auth/member-user.ts";
import { createNotificationStore } from "./libs/postgres/notification-store.ts";
import { createHandleVerifier } from "./domains/identity/index.ts";
import { wireGraph } from "./wiring/graph.ts";

const config = bootOrExit(backendConfig);
const log = createLogger({ service: config.UNSET_SERVICE, commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const connection = connectionOf(config);
await requireSchema(connection, log);
const pool = createPool({
  connection,
  service: "graph-worker",
  max: config.PG_POOL_MAX,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
const lockPool = createPool({
  connection,
  service: "graph-worker-lock",
  max: config.LOCK_POOL_MAX,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
// Graph and notification-settings writes may restore OAuth while holding their lock; use a separate bounded pool.
const graphLockPool = createPool({
  connection,
  service: "graph-lock",
  max: 2,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
const authDatabase = createAuthDatabase({
  connection: { ...connection, username: config.PG_AUTH_USER, password: config.PG_AUTH_PASSWORD.reveal() },
  max: config.PG_AUTH_POOL_MAX,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
const { pdsCall, guard, plcUrl, network, resolveDid, finishRenewals } = await createAtprotoRuntime(
  config,
  pool,
  lockPool,
  log,
).catch(exitOnConfigError);
// The cache Valkey the API uses, so a save there reaches this worker's delivery at once, and a picture check's
// verdict is shared with the API.
const valkey =
  config.VALKEY_URL === undefined
    ? undefined
    : {
        url: config.VALKEY_URL,
        timeoutMs: config.VALKEY_TIMEOUT_MS,
        ...(config.VALKEY_PASSWORD ? { password: config.VALKEY_PASSWORD.reveal() } : {}),
        ...(config.VALKEY_TLS_CA ? { ca: config.VALKEY_TLS_CA.reveal() } : {}),
      };
const { graph, graphDue, spaceNotify } = wireGraph({
  config,
  log,
  pool,
  graphLockPool,
  pdsCall,
  guard,
  plcUrl,
  valkey,
  notificationStore: createNotificationStore(pool),
  memberUser: createMemberUser(authDatabase),
  handles: createHandleVerifier({
    network,
    resolveDid,
    verifyTtlS: config.HANDLE_VERIFY_TTL_S,
    invalidTtlS: config.HANDLE_INVALID_TTL_S,
    cacheMax: config.HANDLE_CACHE_MAX,
    onUnexpected: (error) => log.logError(error),
  }),
});
// Above the loop's longest backoff (300 s), so only a loop that stopped turning reads as down.
const graphPulse = heartbeat(6 * 60_000);
const probe = Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  fetch: probeAnswer(() => Promise.resolve(graphPulse.fresh())),
});
const shutdown = new AbortController();
const running = (async () => {
  try {
    await runGraphWorker(
      {
        take: graphDue.take,
        later: warnOnFailure(log, "graph.requeue_failed", graphDue.later),
        done: warnOnFailure(log, "graph.requeue_failed", graphDue.done),
        sweep: graphDue.sweep,
        authorized: (did) => oauthSessionExists(pool, did),
        reconcile: (did, place) => graph.reconcile(did, place),
        report: ({ count, failed }) => {
          log.info("graph.sync_done", { count });
          if (failed > 0) log.warn("graph.sync_failed", { count: failed });
        },
        beat: graphPulse.beat,
      },
      shutdown.signal,
      { sweepMs: spaceNotify === undefined ? UNNOTIFIED_SWEEP_MS : NOTIFIED_SWEEP_MS },
    );
  } finally {
    await finishRenewals();
    await Promise.allSettled([
      probe.stop(),
      authDatabase.close(),
      pool.close(),
      lockPool.close(),
      graphLockPool.close(),
    ]);
  }
})();
onProcessEvents(
  log,
  () => {
    shutdown.abort();
    return Promise.all([running, finishRenewals()]);
  },
  { graceMs: STOP_WITHIN_MS },
);
await running;
