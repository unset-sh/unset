import { createIdentity } from "../libs/atproto/identity.ts";
import { createIdentityNetwork } from "../libs/atproto/identity-network.ts";
import {
  createOAuthClient,
  hasMoved,
  serverOf,
  keyOfSession,
  keyOfSet,
  type OAuthClientOptions,
  type SavedSession,
  type SavedState,
} from "../libs/atproto/oauth/oauth-client.ts";
import type { GrantOptions } from "../libs/atproto/oauth/grant.ts";
import { createRenewals } from "../libs/atproto/oauth/renewals.ts";
import { createSignInLock } from "../libs/atproto/oauth/sign-in-lock.ts";
import { viewSession } from "../libs/atproto/oauth/view-session.ts";
import { serviceDid } from "../libs/atproto/service-identity.ts";
import { createPdsCall } from "../libs/atproto/pds/pds-call.ts";
import { askForPrivateSpace } from "../libs/atproto/pds/private-space-check.ts";
import { createNetGuard, libraryFetch } from "../libs/egress/index.ts";
import type { GroupGrantStore } from "../libs/postgres/group-grants.ts";
import { createKnownAccounts } from "../libs/postgres/known-accounts.ts";
import {
  createOAuthSessionStore,
  createOAuthStateStore,
  grantsNotRefreshedSince,
  grantsOlderThan,
  grantTried,
  oauthSessionExists,
} from "../libs/postgres/oauth-stores.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import { createReplacedGrantStore } from "../libs/postgres/replaced-grants.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { createRequestLock, createSignInTurn } from "../libs/postgres/work-lease.ts";
import { createJweSealer, type JweSealer } from "@unset-sh/seal";
import { oauthRedirectUri, type BackendConfig } from "../config.ts";
import { askerOf, type Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { timedStep } from "../shared/log/steps.ts";
import { spaceNotices } from "./space-notices.ts";

/** Token restoration, sealing, refresh locks, network policy and the one identity resolver. */
export async function createAtprotoRuntime(
  config: BackendConfig,
  pools: GrantPools,
  userOf: MemberGrantsOptions["userOf"],
  log: Logger,
) {
  const { pool, lockPool } = pools;
  const sealer = createJweSealer(config.SEAL_KEYRING.namedByKey());
  const guard = createNetGuard({
    internalHosts: config.INTERNAL_HOSTS,
    allowLoopback: false,
    commit: config.UNSET_COMMIT,
  });
  const plcUrl = new URL(config.PLC_URL);
  const identity = createIdentity({
    network: createIdentityNetwork({
      guard,
      plcUrl,
      internalHosts: config.INTERNAL_HOSTS,
      httpTimeoutMs: config.IDENTITY_HTTP_TIMEOUT_MS,
      dnsTimeoutMs: config.IDENTITY_DNS_TIMEOUT_MS,
    }),
    plcUrl,
    internalHosts: config.INTERNAL_HOSTS,
    ttlMs: config.IDENTITY_CACHE_TTL_S * 1000,
    absentTtlMs: config.IDENTITY_ABSENT_TTL_S * 1000,
    max: config.IDENTITY_CACHE_MAX,
    ownDid: serviceDid(config.WEB_ORIGIN),
    isMember: (did) => createKnownAccounts(pool).signedInOrInChat(did),
    onUnexpected: (error) => log.logError(error),
  });
  const oauthFetch = libraryFetch(guard);
  const grants = await createMemberGrants({
    userOf,
    pool,
    lockPool,
    sealer,
    log,
    redirectUri: oauthRedirectUri(config.WEB_ORIGIN),
    ...(config.ATPROTO_OAUTH_KEYSET ? { signingKeyset: config.ATPROTO_OAUTH_KEYSET } : {}),
    fetch: (input, init) => timedStep("pds-fetch", () => oauthFetch(input, init)),
    identityResolver: identity.oauth,
    knownPds: identity.knownPds,
  });
  return { sealer, guard, identity, ...grants };
}

/** `lockPool` is for leases, which hold no connection (libs/postgres/work-lease.ts). */
export type GrantPools = { readonly pool: Pool; readonly lockPool: Pool };

type MemberGrantsOptions = Pick<
  OAuthClientOptions,
  "redirectUri" | "signingKeyset" | "fetch" | "identityResolver" | "knownPds" | "log"
> &
  GrantPools & {
    readonly sealer: JweSealer;
    /** The user an account belongs to now, or null (libs/auth/member-user.ts). */
    readonly userOf: (did: string) => Promise<string | null>;
  };

/** The members' OAuth grants over Postgres: their stores and locks, the client on them, and the calls that use them. */
export async function createMemberGrants(options: MemberGrantsOptions) {
  const { pool, lockPool, userOf, sealer, log } = options;
  const sessionStore = createOAuthSessionStore<SavedSession>({ pool, sealer, log });
  const stateStore = createOAuthStateStore<SavedState>({ pool, sealer, log });
  // The library reaches the token sets and its lock through the sign-in lock, so a sign-in replaces an account's token
  // set in place and a last sign-out cannot race it (sign-in-lock.ts).
  const requestLock = createRequestLock({ pool: lockPool, log });
  const turn = createSignInTurn({ pool: lockPool, log });
  const renewals = createRenewals();
  const signInLock = createSignInLock({
    store: {
      ...sessionStore,
      get: (did, read) => timedStep("token-read", () => sessionStore.get(did, read)),
      renew: (did, known, value) => sessionStore.renew(did, known, value, renewals.storeUntil()),
      keyOf: keyOfSet,
    },
    lock: (name, fn, onLost) => timedStep("oauth-lock", () => requestLock(name, fn, onLost)),
    turn: (name, fn, onLost) => timedStep("oauth-lock", () => turn(name, fn, onLost)),
  });
  const {
    client,
    clientFor,
    metadata: oauthClientMetadata,
    exchange,
    endSaved,
  } = await createOAuthClient({
    redirectUri: options.redirectUri,
    ...(options.signingKeyset ? { signingKeyset: options.signingKeyset } : {}),
    // The library reads a state only to finish its sign-in, then deletes it. Taken at once, it finishes one callback.
    stateStore: { ...stateStore, get: (state) => stateStore.take(state) },
    sessionStore: signInLock.tokenSets,
    requestLock: (name, fn) => signInLock.requestLock(name, renewals.under(fn)),
    groupLock: (name, fn) => requestLock(name, renewals.under(fn)),
    fetch: renewals.fetch(options.fetch),
    identityResolver: options.identityResolver,
    knownPds: options.knownPds,
    log,
  });
  // Every call to a member's PDS restores their OAuth session here (pds-call.ts). A grant found dead is deleted,
  // through the sign-in lock so a newer sign-in's stays; the member's browsers stay signed in and reconnect.
  const { pdsCall: untimed, checkGrant } = createPdsCall({
    client,
    attempt: (use, session) => signInLock.attempt(use, session === undefined ? undefined : keyOfSession(session)),
    forReads: (did, session) =>
      viewSession<SavedSession>(session, {
        used: signInLock.used,
        stillStored: (version) => signInLock.stillStored(did, version),
        moved: (saved) => hasMoved(options.knownPds, did, saved),
      }),
    forgetGrant: (did) => signInLock.tokenSets.del(did),
    tokenSetRemains: (did) => oauthSessionExists(pool, did),
    async sameAccount(did) {
      const asker = askerOf(did);
      return asker === undefined || (await userOf(did)) === asker.userId;
    },
    spaceOpen: spaceNotices(userOf, createNotificationStore(pool)),
    log,
  });
  const pdsCall: typeof untimed = (ctx, did, op, opts) => timedStep("pds", () => untimed(ctx, did, op, opts));
  return {
    sessionStore,
    /** The host a member's own calls go to, for a limit to count them by; undefined without a grant. One SELECT. */
    grantServer: async (did: Did): Promise<string | undefined> => {
      const saved = await sessionStore.get(did);
      return saved === undefined ? undefined : serverOf(options.knownPds, did, saved);
    },
    stateStore,
    signInLock,
    /** For the process's stop, before its pools close: no refresh token is spent from here on, and those spent land. */
    finishRenewals: () => renewals.finish(),
    client,
    /** What a sign-in is made of (grant.ts), but for the lookup of a handle and where new accounts are made. */
    signInParts: {
      client,
      pending: async (state: string) => (await stateStore.get(state))?.appState,
      abandon: (state: string) => stateStore.del(state),
      exchange,
      endSaved,
      replaced: createReplacedGrantStore<SavedSession>({ pool, sealer, log }),
      askForSpaces: askForPrivateSpace,
      scopes: signInLock,
      log,
    } satisfies Partial<GrantOptions>,
    /** The client over one member's community grants (group-grants.ts), storing a renewal within the time it has. */
    clientFor: (grants: GroupGrantStore<SavedSession>) =>
      clientFor({ ...grants, set: (group, value) => grants.set(group, value, renewals.storeUntil()) }),
    oauthClientMetadata,
    pdsCall,
    liveGrants: {
      notRefreshedSince: (dids: readonly string[], olderThanS: number, limit: number) =>
        grantsNotRefreshedSince(pool, dids, olderThanS, limit),
      olderThan: (ageS: number) => grantsOlderThan(pool, ageS),
      tried: (did: string) => grantTried(pool, did),
      check: checkGrant,
    },
  };
}
