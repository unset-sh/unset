// What every area shares: the Postgres pools, the auth database, the AT Protocol runtime, OpenFGA, the two Valkeys,
// unset's service identity, handle checks and the public read of members' pages.
import { exitOnConfigError } from "@unset-sh/server-kit";
import { loadServiceIdentity } from "../libs/atproto/service-identity.ts";
import { type SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { createMemberEmail, createMemberUser } from "../libs/auth/member-user.ts";
import { createNetGuard, libraryFetch } from "../libs/egress/index.ts";
import { createAuthConnection } from "../libs/auth/create.ts";
import { createDatabase } from "../libs/postgres/create.ts";
import { createValkeys } from "../libs/valkey/create.ts";
import { createAccountChecks } from "../libs/postgres/account-checks.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import { createGroupGrantStores } from "../libs/postgres/group-grants.ts";
import { createMembers } from "../libs/postgres/members.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { BackendConfig } from "../config.ts";
import { createHandleVerifier } from "../domains/identity/index.ts";
import { createAtprotoRuntime } from "./atproto-runtime.ts";
import { wireAuthz } from "./authz.ts";
import type { Logger } from "../shared/log/index.ts";

export type Base = { readonly config: BackendConfig; readonly log: Logger };

export async function wireStores({ config, log }: Base) {
  const database = createDatabase(config);
  const { ready: _databaseReady, ...pools } = database;
  const { pool, lockPool, groupLockPool } = pools;
  const authDatabase = createAuthConnection(config);
  const runtime = await createAtprotoRuntime(config, pool, lockPool, log, groupLockPool).catch(exitOnConfigError);
  const serviceIdentity = await loadServiceIdentity(config.WEB_ORIGIN, config.SERVICE_SIGNING_KEY).catch(
    exitOnConfigError,
  );
  // Every decision on who may do what goes through `authorizer`; sign-in and each page change record what it reads.
  const { authz, authorizer, publicPages, facts, queued, pluginProjection, finishComparison } = wireAuthz(
    config,
    log,
    pool,
  );
  const valkeys = createValkeys(config);
  const { cache: valkey, queue: queueValkey } = valkeys;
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
  const narrowings = createPageNarrowings(pool);
  const publicProfiles = createPublicProfiles({
    fetch: libraryFetch(runtime.guard, runtime.plcUrl),
    plcUrl: runtime.plcUrl,
    dnsTimeoutMs: config.IDENTITY_DNS_TIMEOUT_MS,
    index: appview,
    narrowings,
  });
  return {
    narrowings,
    config,
    log,
    database,
    ...pools,
    authDatabase,
    ...runtime,
    serviceIdentity,
    publicGuard: createNetGuard({ internalHosts: [], allowLoopback: false, commit: config.UNSET_COMMIT }),
    groupGrants: createGroupGrantStores<SavedSession>({ pool, sealer: runtime.sealer, log }),
    authz,
    authorizer,
    publicPages,
    facts,
    queued,
    pluginProjection,
    finishComparison,
    valkeys,
    valkey,
    queueValkey,
    tls,
    handles,
    appview,
    accountChecks: createAccountChecks(pool),
    publicProfiles,
    members: createMembers(pool),
    memberUser: createMemberUser(authDatabase),
    memberEmail: createMemberEmail(authDatabase),
    notificationStore: createNotificationStore(pool),
  };
}

export type Stores = Awaited<ReturnType<typeof wireStores>>;
