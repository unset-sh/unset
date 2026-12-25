// What every area shares: the Postgres pools, the auth database, the AT Protocol runtime, who decides permissions, the two Valkeys,
// unset's service identity and the public read of members' pages.
import { createTrustStore } from "../libs/postgres/trust-store.ts";
import { createSettled } from "../shared/trust.ts";
import { exitOnConfigError } from "@unset-sh/server-kit";
import { loadServiceIdentity } from "../libs/atproto/service-identity.ts";
import { type SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { createMemberEmail, createMemberJoined, createMemberUser } from "../libs/auth/member-user.ts";
import { createNetGuard, libraryFetch } from "../libs/egress/index.ts";
import { createAuthDatabase } from "../libs/auth/index.ts";
import { connectionOf } from "../libs/postgres/config.ts";
import { createDatabase } from "../libs/postgres/create.ts";
import { createValkeys } from "../libs/valkey/create.ts";
import { createAccountChecks } from "../libs/postgres/account-checks.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import { createGroupGrantEnds } from "../libs/postgres/group-grant-ends.ts";
import { endedGrantOf } from "../libs/atproto/group-host/revoke.ts";
import { createGroupGrantStores } from "../libs/postgres/group-grants.ts";
import { createPictureServers } from "../libs/postgres/picture-servers.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import type { BackendConfig } from "../config.ts";
import { createAtprotoRuntime } from "./atproto-runtime.ts";
import { wireAuthz } from "./authz.ts";
import type { Logger } from "../shared/log/index.ts";

export type Base = { readonly config: BackendConfig; readonly log: Logger };

export async function wireStores({ config, log }: Base) {
  const database = createDatabase(config, log);
  const { ready: _databaseReady, ...pools } = database;
  const { pool } = pools;
  // Better Auth's own pool, as the separate `backend_auth` login.
  const authDatabase = createAuthDatabase({
    connection: { ...connectionOf(config), username: config.PG_AUTH_USER, password: config.PG_AUTH_PASSWORD.reveal() },
    max: config.PG_AUTH_POOL_MAX,
    connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
    log,
  });
  const memberUser = createMemberUser(authDatabase);
  const runtime = await createAtprotoRuntime(config, pools, memberUser, log).catch(exitOnConfigError);
  const serviceIdentity = await loadServiceIdentity(config.WEB_ORIGIN, config.SERVICE_SIGNING_KEY, {
    pds: config.SIGN_UP_SERVER,
  }).catch(exitOnConfigError);
  // Every decision on who may do what goes through `authorizer`; each page change records the level it reads.
  const { authorizer, publicPages, facts } = wireAuthz(log, pool);
  const valkeys = createValkeys(config);
  const { cache: valkey, queue: queueValkey, queueOptions } = valkeys;
  // config.ts holds all three or none, and none only in dev and test.
  const { INTERNAL_TLS_CERT: cert, INTERNAL_TLS_KEY: key, INTERNAL_TLS_CLIENT_CA: clientCa } = config;
  const tls =
    cert && key && clientCa ? { cert: cert.reveal(), key: key.reveal(), clientCa: clientCa.reveal() } : undefined;
  const appview = createAppviewIndex(pool);
  const narrowings = createPageNarrowings(pool);
  const standings = createTrustStore(pool);
  const covers = (pds: URL) => config.INDEXED_SERVERS.includes(pds.hostname);
  if (config.INDEXED_SERVERS.length === 0) log.warn("index.no_servers");
  const publicProfiles = createPublicProfiles({
    fetch: libraryFetch(runtime.guard),
    identity: runtime.identity,
    index: appview,
    covers,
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
    groupGrantEnds: createGroupGrantEnds({ pool, sealer: runtime.sealer, log, keep: endedGrantOf }),
    authorizer,
    publicPages,
    facts,
    valkeys,
    valkey,
    queueValkey,
    queueOptions,
    tls,
    appview,
    covers,
    accountChecks: createAccountChecks(pool),
    publicProfiles,
    pictureServers: createPictureServers(pool, async (did) => covers(await runtime.identity.pdsOf(did))),
    memberUser,
    memberEmail: createMemberEmail(authDatabase),
    settledMember: createSettled({
      joinedAt: createMemberJoined(authDatabase),
      get: (did) => standings.get(did),
    }),
    notificationStore: createNotificationStore(pool),
  };
}

export type Stores = Awaited<ReturnType<typeof wireStores>>;
