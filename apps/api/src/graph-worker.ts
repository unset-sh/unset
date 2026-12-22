// Separate process: synchronizes private relationship state without a browser or inbox visit, and brings the
// authorizer in line with each main page whose visibility the index saw change.
import { bootOrExit, exitOnConfigError, heartbeat, onProcessEvents, probeAnswer } from "@unset-sh/server-kit";
import { backendConfig } from "./config.ts";
import { STOP_WITHIN_MS } from "./libs/atproto/oauth/renewals.ts";
import { createAtprotoRuntime } from "./wiring/atproto-runtime.ts";
import { NOTIFIED_SWEEP_MS, runGraphWorker, UNNOTIFIED_SWEEP_MS } from "./server/jobs/graph-worker.ts";
import { createLogger, warnOnFailure } from "./shared/log/index.ts";
import { libraryFetch } from "./libs/egress/index.ts";
import { connectionOf } from "./libs/postgres/config.ts";
import { countProfileLevels } from "./libs/postgres/authorizer.ts";
import { createPool } from "./libs/postgres/pool.ts";
import { requireSchema } from "./libs/postgres/require-schema.ts";
import { oauthSessionExists } from "./libs/postgres/oauth-stores.ts";
import { createAuthDatabase } from "./libs/auth/database.ts";
import { createMemberUser } from "./libs/auth/member-user.ts";
import { createNotificationStore } from "./libs/postgres/notification-store.ts";
import { createAccountChecks } from "./libs/postgres/account-checks.ts";
import { readHostStatus } from "./libs/atproto/pds/host-status.ts";
import { createHandleVerifier, type Did } from "./domains/identity/index.ts";
import { checkAccounts } from "./server/jobs/account-checks.ts";
import { reportPageSync, runPageSync } from "./server/jobs/page-sync.ts";
import { wireAuthz } from "./wiring/authz.ts";
import { wireGraph } from "./wiring/graph.ts";
import { wireImages } from "./wiring/images.ts";
import { wirePageCards } from "./wiring/page-cards.ts";
import { wirePageSync } from "./wiring/page-sync.ts";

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
const { queued } = wireAuthz(config, log, pool);
const publicRepos = {
  fetch: libraryFetch(guard, plcUrl),
  pdsOf: async (did: Did) => (await resolveDid(did, { consistency: "fresh" })).pds,
};
// Moving a page's cards with the API's own pieces: the same guarded stores, page lock and checked picture reads, so a
// picture Ozone refused stays where it is and the change is tried again.
const { pageLease, pageChanges, narrowings, finishPage } = wirePageCards(
  { log, pool, pageLockPool, pdsCall, facts: queued.facts, publicRepos },
  wireImages({ config, log, guard, plcUrl, pdsCall, valkey }),
);
const pageSync = wirePageSync({ log, pool, pageChanges, pageLease, finishPage, repair: queued.repair });
const accountChecks = createAccountChecks(pool);
const checkInactive = async (): Promise<void> => {
  try {
    const { count, failed } = await checkAccounts({
      ...accountChecks,
      ask: async (did) => {
        const pds = await publicRepos.pdsOf(did);
        return pds === null ? undefined : readHostStatus(publicRepos.fetch, pds, did);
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
/** How far the levels Postgres decides from are from complete: read only, and never the reason a sweep fails. */
const reportLevels = () =>
  countProfileLevels(pool).then(
    (counts) => {
      for (const [kind, count] of Object.entries(counts)) log.info("authz.levels", { kind, count });
    },
    () => log.warn("authz.levels_uncounted"),
  );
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
      ),
      runPageSync(
        {
          ...pageSync,
          sweep: async () => {
            await pageSync.sweep();
            await reportLevels();
          },
          before: beforePageSync,
          report: reportPageSync(log),
          beat: pagePulse.beat,
        },
        shutdown.signal,
      ),
    ]);
  } finally {
    await finishRenewals();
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
onProcessEvents(
  log,
  () => {
    shutdown.abort();
    return Promise.all([running, finishRenewals()]);
  },
  { graceMs: STOP_WITHIN_MS },
);
await running;
