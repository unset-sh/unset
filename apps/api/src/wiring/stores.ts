// What every area shares: the Postgres pools, the auth database, the AT Protocol runtime, OpenFGA, the two Valkeys,
// unset's service identity, handle checks and the public read of members' pages.
import { ping } from "@unset-sh/db";
import { exitOnConfigError } from "@unset-sh/server-kit";
import { loadServiceIdentity } from "../adapters/atproto/service-identity.ts";
import { type SavedSession } from "../adapters/atproto/oauth/oauth-client.ts";
import { createPublicProfiles } from "../adapters/atproto/public-profile.ts";
import { createAuthDatabase } from "../adapters/auth/index.ts";
import { createMemberEmail, createMemberUser } from "../adapters/auth/member-user.ts";
import { createNetGuard, libraryFetch } from "../adapters/egress/index.ts";
import { createOpenFgaAuthz } from "../adapters/openfga/index.ts";
import { createAppviewIndex } from "../adapters/postgres/appview-index.ts";
import { connectionOf } from "../adapters/postgres/config.ts";
import { createGroupGrantStores } from "../adapters/postgres/group-grants.ts";
import { createMembers } from "../adapters/postgres/members.ts";
import { createNotificationStore } from "../adapters/postgres/notification-store.ts";
import { createPool } from "../adapters/postgres/pool.ts";
import { answers, clientOf } from "../adapters/valkey/client.ts";
import type { BackendConfig } from "../config.ts";
import { createHandleVerifier } from "../domains/identity/index.ts";
import { createAtprotoRuntime } from "../server/atproto-runtime.ts";
import type { Logger } from "../shared/log/index.ts";

export type Base = { readonly config: BackendConfig; readonly log: Logger };

export async function wireStores({ config, log }: Base) {
  const connection = connectionOf(config);
  const pool = createPool({
    connection,
    service: "backend",
    max: config.PG_POOL_MAX,
    connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
  });
  const lockPool = createPool({
    connection,
    service: "backend-lock",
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
  // Bookmark writes call the PDS, which may take the OAuth lock from lockPool, while holding their member lock.
  const bookmarkLockPool = createPool({
    connection,
    service: "bookmark-lock",
    max: 2,
    connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
  });
  // unset's grants on communities are revoked while an erasure holds the member's OAuth lock from lockPool.
  const groupLockPool = createPool({
    connection,
    service: "group-lock",
    max: 2,
    connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
  });
  // A plugin removal takes its pluginData lock from lockPool while holding its install lock.
  const pluginInstallLockPool = createPool({
    connection,
    service: "plugin-install-lock",
    max: 2,
    connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
  });
  // The erasure lock is taken while a sign-in or the erasure retry holds the account's OAuth lock from lockPool.
  const erasureLockPool = createPool({
    connection,
    service: "erasure-lock",
    max: 2,
    connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
  });
  // A request-path deletion holds its member lock across the PDS calls, which may take the OAuth lock from lockPool.
  const deletionLockPool = createPool({
    connection,
    service: "deletion-lock",
    max: 2,
    connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
  });
  const authDatabase = createAuthDatabase({
    connection: {
      ...connection,
      username: config.PG_AUTH_USER,
      password: config.PG_AUTH_PASSWORD.reveal(),
    },
    max: config.PG_AUTH_POOL_MAX,
    connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
    log,
  });
  const runtime = await createAtprotoRuntime(config, pool, lockPool, log, groupLockPool).catch(exitOnConfigError);
  const serviceIdentity = await loadServiceIdentity(config.WEB_ORIGIN, config.SERVICE_SIGNING_KEY).catch(
    exitOnConfigError,
  );
  // Every decision on who may do what goes to OpenFGA, and sign-in records what it decides from.
  const {
    authorizer,
    facts,
    plugins: pluginProjection,
  } = createOpenFgaAuthz({
    url: config.OPENFGA_URL,
    storeId: config.OPENFGA_STORE_ID,
    modelId: config.OPENFGA_MODEL_ID,
    key: config.OPENFGA_KEY,
    timeoutMs: config.OPENFGA_TIMEOUT_MS,
    log,
  });
  const valkey =
    config.VALKEY_URL === undefined
      ? undefined
      : {
          url: config.VALKEY_URL,
          timeoutMs: config.VALKEY_TIMEOUT_MS,
          ...(config.VALKEY_PASSWORD ? { password: config.VALKEY_PASSWORD.reveal() } : {}),
          ...(config.VALKEY_TLS_CA ? { ca: config.VALKEY_TLS_CA.reveal() } : {}),
        };
  // The queue Valkey, which never evicts: plugin events, run tokens, notice limits, new members' daily counts and
  // report-once claims, as the API's own ACL user with its own password.
  const queueValkey =
    valkey === undefined || config.VALKEY_QUEUE_URL === undefined
      ? valkey
      : {
          url: config.VALKEY_QUEUE_URL,
          timeoutMs: valkey.timeoutMs,
          username: config.VALKEY_QUEUE_USER,
          ...(config.VALKEY_QUEUE_PASSWORD ? { password: config.VALKEY_QUEUE_PASSWORD.reveal() } : {}),
          ...(valkey.ca === undefined ? {} : { ca: valkey.ca }),
        };
  const queueClient = queueValkey === undefined ? undefined : clientOf(queueValkey);
  const queueUp = async () =>
    queueValkey === undefined || queueClient === undefined || (await answers(queueClient, queueValkey.timeoutMs));
  /**
   * Ready when both pools, OpenFGA and the queue Valkey (when configured) answer; one that is down makes /health 503,
   * never an exception. The cache Valkey stays out: the API serves without it.
   */
  const ready = async (): Promise<boolean> => {
    const backendUp = ping(pool).then(
      () => true,
      () => false,
    );
    const [own, auth, decides, queued] = await Promise.all([
      backendUp,
      authDatabase.ready(),
      authorizer.ready(),
      queueUp(),
    ]);
    return own && auth && decides && queued;
  };
  // config.ts holds all three or none, and none only in dev and test.
  const { INTERNAL_TLS_CERT: cert, INTERNAL_TLS_KEY: key, INTERNAL_TLS_CLIENT_CA: clientCa } = config;
  const tls =
    cert && key && clientCa ? { cert: cert.reveal(), key: key.reveal(), clientCa: clientCa.reveal() } : undefined;
  const handles = createHandleVerifier({
    network: runtime.network,
    resolveDid: runtime.resolveDid,
    verifyTtlS: config.HANDLE_VERIFY_TTL_S,
    invalidTtlS: config.HANDLE_INVALID_TTL_S,
    cacheMax: config.HANDLE_CACHE_MAX,
    onUnexpected: (error) => log.logError(error),
  });
  const appview = createAppviewIndex(pool);
  const publicProfiles = createPublicProfiles({
    fetch: libraryFetch(runtime.guard, runtime.plcUrl),
    plcUrl: runtime.plcUrl,
    dnsTimeoutMs: config.IDENTITY_DNS_TIMEOUT_MS,
    index: appview,
  });
  return {
    config,
    log,
    pool,
    lockPool,
    graphLockPool,
    bookmarkLockPool,
    pluginInstallLockPool,
    erasureLockPool,
    deletionLockPool,
    authDatabase,
    ...runtime,
    serviceIdentity,
    publicGuard: createNetGuard({ internalHosts: [], allowLoopback: false, commit: config.UNSET_COMMIT }),
    groupGrants: createGroupGrantStores<SavedSession>({ pool, sealer: runtime.sealer, log }),
    authorizer,
    facts,
    pluginProjection,
    valkey,
    queueValkey,
    ready,
    tls,
    handles,
    appview,
    publicProfiles,
    members: createMembers(pool),
    memberUser: createMemberUser(authDatabase),
    memberEmail: createMemberEmail(authDatabase),
    notificationStore: createNotificationStore(pool),
  };
}

export type Stores = Awaited<ReturnType<typeof wireStores>>;
