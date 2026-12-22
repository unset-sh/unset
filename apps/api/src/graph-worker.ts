// Separate process: synchronizes private relationship state without a browser or inbox visit, and brings the
// authorizer in line with each main page whose visibility the index saw change.
import { bootOrExit, exitOnConfigError, heartbeat, onProcessEvents, probeAnswer } from "@unset-sh/server-kit";
import { backendConfig } from "./config.ts";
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
import { createAccountChecks } from "./libs/postgres/account-checks.ts";
import { readHostStatus } from "./libs/atproto/pds/host-status.ts";
import { libraryFetch } from "./libs/egress/index.ts";
import { createOpenFgaAuthz } from "./libs/openfga/index.ts";
import { createHandleVerifier } from "./domains/identity/index.ts";
import { checkAccounts } from "./server/jobs/account-checks.ts";
import { reportPageSync, runPageSync, syncPage } from "./server/jobs/page-sync.ts";
import { wireGraph } from "./wiring/graph.ts";
import { wireImages } from "./wiring/images.ts";
import { wirePageCards } from "./wiring/page-cards.ts";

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
// Moving a page's cards calls the PDS, which may take the OAuth lock from lockPool, while holding the page's lock. The
// worker moves one page at a time.
const pageLockPool = createPool({
  connection,
  service: "page-lock",
  max: 1,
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
const { pdsCall, guard, plcUrl, network, resolveDid } = await createAtprotoRuntime(config, pool, lockPool, log).catch(
  exitOnConfigError,
);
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
const { facts } = createOpenFgaAuthz({
  url: config.OPENFGA_URL,
  storeId: config.OPENFGA_STORE_ID,
  modelId: config.OPENFGA_MODEL_ID,
  key: config.OPENFGA_KEY,
  timeoutMs: config.OPENFGA_TIMEOUT_MS,
  log,
});
// Moving a page's cards with the API's own pieces: the same guarded stores, page lock and checked picture reads, so a
// picture Ozone refused stays where it is and the change is tried again.
const { pageLease, pageChanges, narrowings, finishPage } = wirePageCards(
  { log, pool, pageLockPool, pdsCall, facts },
  wireImages({ config, log, guard, plcUrl, pdsCall, valkey }),
);
const syncPageChange = syncPage({
  finish: finishPage,
  locked: (did, work) =>
    pageLease.run(did, async () => {
      const value = await work();
      if (!pageLease.held()) throw new Error("page lock lost");
      return value;
    }),
  failed: () => log.warn("page.rehome_failed"),
});
const accountChecks = createAccountChecks(pool);
const publicFetch = libraryFetch(guard, plcUrl);
const checkInactive = async (): Promise<void> => {
  try {
    const { count, failed } = await checkAccounts({
      ...accountChecks,
      ask: async (did) => {
        const { pds } = await resolveDid(did, { consistency: "fresh" });
        return pds === null ? undefined : readHostStatus(publicFetch, pds, did);
      },
    });
    if (count > 0) log.info("account.checked", { count });
    if (failed > 0) log.warn("account.check_failed", { count: failed });
  } catch {
    log.warn("account.check_failed");
  }
};
/** Before each pass: inactive accounts are asked about again, and changes left unfinished get another try. */
const beforePageSync = async (): Promise<void> => {
  await checkInactive();
  await narrowings.wake();
};
// Above the graph loop's longest backoff (300 s) and page sync's (160 s), so only a loop that stopped turning reads as down.
const graphPulse = heartbeat(6 * 60_000);
const pagePulse = heartbeat(3 * 60_000);
const probe = Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  fetch: probeAnswer(() => Promise.resolve(graphPulse.fresh() && pagePulse.fresh())),
});
const shutdown = new AbortController();
const running = (async () => {
  try {
    await Promise.all([
      runGraphWorker(
        {
          take: graphDue.take,
          later: warnOnFailure(log, "graph.requeue_failed", graphDue.later),
          sweep: graphDue.sweep,
          authorized: (did) => oauthSessionExists(pool, did),
          reconcile: (did) => graph.reconcile(did),
          report: ({ count, failed }) => {
            log.info("graph.sync_done", { count });
            if (failed > 0) log.warn("graph.sync_failed", { count: failed });
          },
          beat: graphPulse.beat,
        },
        shutdown.signal,
        { sweepMs: spaceNotify === undefined ? UNNOTIFIED_SWEEP_MS : NOTIFIED_SWEEP_MS },
      ),
      runPageSync(
        {
          take: pageChanges.take,
          done: pageChanges.done,
          later: pageChanges.later,
          sweep: pageChanges.sweep,
          before: beforePageSync,
          sync: syncPageChange,
          report: reportPageSync(log),
          beat: pagePulse.beat,
        },
        shutdown.signal,
      ),
    ]);
  } finally {
    await Promise.allSettled([
      probe.stop(),
      authDatabase.close(),
      pool.close(),
      lockPool.close(),
      pageLockPool.close(),
      graphLockPool.close(),
    ]);
  }
})();
onProcessEvents(log, () => {
  shutdown.abort();
  return running;
});
await running;
