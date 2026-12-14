// Separate process: synchronizes private relationship state without a browser or inbox visit, and brings the
// authorizer in line with each main page whose visibility the index saw change.
import { bootOrExit, exitOnConfigError, heartbeat, onProcessEvents, probeAnswer } from "@unset-sh/server-kit";
import { backendConfig } from "./config.ts";
import { createAtprotoRuntime } from "./server/atproto-runtime.ts";
import { NOTIFIED_SWEEP_MS, runGraphWorker, UNNOTIFIED_SWEEP_MS } from "./server/graph-worker.ts";
import { createLogger, warnOf, warnOnFailure } from "./shared/log/index.ts";
import { connectionOf } from "./adapters/postgres/config.ts";
import { createPool } from "./adapters/postgres/pool.ts";
import { createGraphDue } from "./adapters/postgres/graph-due.ts";
import { createSpaceNotify, watchedSpace } from "./domains/graph/space-notify.ts";
import { oauthSessionExists } from "./adapters/postgres/oauth-stores.ts";
import { LockNamespace, withAdvisoryLock } from "./adapters/postgres/lock.ts";
import { createMembers } from "./adapters/postgres/members.ts";
import { createAuthDatabase } from "./adapters/auth/database.ts";
import { createMemberUser } from "./adapters/auth/member-user.ts";
import { createNotificationStore } from "./adapters/postgres/notification-store.ts";
import {
  createForeignSpaceWrites,
  createMemberLists,
  createPrivateRecords,
  newRecordKey,
} from "./adapters/atproto/pds/space-repo.ts";
import { createSpaceReader } from "./adapters/atproto/space-reader.ts";
import { libraryFetch } from "./adapters/egress/index.ts";
import { createGraph } from "./domains/graph/graph.ts";
import { notify } from "./domains/notifications/notifications.ts";
import { memberNotificationSettings } from "./server/notification-settings.ts";
import { createOpenFgaAuthz } from "./adapters/openfga/index.ts";
import { createPageStore } from "./adapters/atproto/pds/page-store.ts";
import { createPageChanges } from "./adapters/postgres/page-changes.ts";
import { createProfileVisibility } from "./domains/profile/operations.ts";
import { runPageSync } from "./server/page-sync.ts";

const config = bootOrExit(backendConfig);
const log = createLogger({ service: config.UNSET_SERVICE, commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const connection = connectionOf(config);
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
  log,
});
const { pdsCall, guard, plcUrl } = await createAtprotoRuntime(config, pool, lockPool, log).catch(exitOnConfigError);
const memberUser = createMemberUser(authDatabase);
const spaceNotify =
  config.SPACE_NOTIFY_KEY === undefined
    ? undefined
    : createSpaceNotify(
        new Uint8Array(Buffer.from(config.SPACE_NOTIFY_KEY.reveal())),
        new URL(config.WEB_ORIGIN).origin,
      );
const graphDue = createGraphDue(pool);
const notificationStore = createNotificationStore(pool);
const spaceReader = createSpaceReader({
  pdsCall,
  fetch: libraryFetch(guard, plcUrl),
  plcUrl,
  ...(spaceNotify === undefined
    ? {}
    : {
        notify: spaceNotify.registration,
        unconfirmed: (did, space) => {
          if (watchedSpace(space)?.kind === "inbox")
            void graphDue.later(did, 0, UNNOTIFIED_SWEEP_MS).catch(warnOf(log, "graph.requeue_failed"));
        },
      }),
});
// The cache Valkey the API uses, so a save there reaches this worker's delivery at once.
const notificationSettings = memberNotificationSettings(
  pdsCall,
  config.VALKEY_URL === undefined
    ? undefined
    : {
        url: config.VALKEY_URL,
        timeoutMs: config.VALKEY_TIMEOUT_MS,
        ...(config.VALKEY_PASSWORD ? { password: config.VALKEY_PASSWORD.reveal() } : {}),
        ...(config.VALKEY_TLS_CA ? { ca: config.VALKEY_TLS_CA.reveal() } : {}),
      },
  { pool: graphLockPool, log },
  spaceReader,
);
const graph = createGraph({
  own: createPrivateRecords(pdsCall),
  foreign: createForeignSpaceWrites(pdsCall),
  members: createMemberLists(pdsCall),
  reader: spaceReader,
  isMember: (did) => createMembers(pool).has(did),
  serialize: (did, fn) =>
    withAdvisoryLock({ pool: graphLockPool, log }, LockNamespace.graph, did, fn, { keepAlive: true }),
  tell: warnOnFailure(log, "graph.tell_failed", async (to, reason, about) => {
    const userId = await memberUser(to);
    if (userId === null) return;
    await notify(
      // One entry per reason and account a day, however often they follow, unfollow and follow again.
      {
        insert: async (notification) => {
          const choice = await notificationSettings.choose(to, notification);
          if (!choice.show) return;
          await notificationStore.insertUnder(userId, { ...notification, counted: choice.badge }, 1, 24);
        },
      },
      { reason, topic: about },
    );
  }),
  pending: warnOnFailure(log, "graph.pending_failed", graphDue.changed),
  newKey: newRecordKey,
  now: () => new Date().toISOString(),
});
const { facts } = createOpenFgaAuthz({
  url: config.OPENFGA_URL,
  storeId: config.OPENFGA_STORE_ID,
  modelId: config.OPENFGA_MODEL_ID,
  key: config.OPENFGA_KEY,
  timeoutMs: config.OPENFGA_TIMEOUT_MS,
  log,
});
const pages = createProfileVisibility({
  store: createPageStore(pdsCall),
  facts,
  now: () => new Date().toISOString(),
});
const pageChanges = createPageChanges(pool);
// Above the graph loop's longest backoff (300 s) and page sync's (160 s), so only a loop that stopped turning reads as down.
const graphPulse = heartbeat(6 * 60_000);
const pagePulse = heartbeat(3 * 60_000);
const probe = Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  fetch: probeAnswer(async () => graphPulse.fresh() && pagePulse.fresh()),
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
          later: pageChanges.later,
          sync: (did) => pages.sync(did),
          report: ({ count, failed }) => {
            log.info("page.sync_done", { count });
            if (failed > 0) log.warn("page.sync_failed", { count: failed });
          },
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
      graphLockPool.close(),
    ]);
  }
})();
onProcessEvents(log, () => {
  shutdown.abort();
  return running;
});
await running;
