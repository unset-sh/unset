// The one atproto OAuth client. DPoP-bound tokens; state and token sets live in the sealed Postgres stores
// (postgres/oauth-stores.ts); a refresh is serialised across replicas by a lease; every request goes through
// the egress guard; identities resolve through the shared resolver (../identity.ts). Localhost uses atproto's
// loopback exception; HTTPS uses private_key_jwt with an API-only keyset the operator places.
import { JoseKey } from "@atproto/jwk-jose";
import {
  type InternalStateData,
  type Key,
  Keyset,
  OAuthClient,
  type OAuthClientMetadataInput,
  type OAuthSession,
  type RuntimeImplementation,
  type RuntimeLock,
  type Session,
  TokenInvalidError,
  TokenRefreshError,
  TokenRevokedError,
} from "@atproto/oauth-client";
import { buildAtprotoLoopbackClientMetadata } from "@atproto/oauth-types";
import type { Did } from "../../../shared/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { StoreError } from "../../../shared/store-error.ts";
import { ConfigError, type Secret } from "@unset-sh/server-kit";
import type { OAuthClientMetadata } from "../../../modules/session/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import { boundMemberFetch } from "../bounded-fetch.ts";
import type { Identity } from "../identity.ts";
import { writeCheckedFetch } from "../write-check.ts";
import { SCOPE } from "./scopes.ts";

/** A private JWK as the library writes one (`Key.privateJwk`); read back with JoseKey.fromJWK. */
type PrivateJwk = Readonly<Record<string, unknown>>;
/** What the state store keeps: the library's state with its DPoP key as a private JWK, so it can be sealed as JSON. */
export type SavedState = Omit<InternalStateData, "dpopKey"> & { readonly dpopJwk: PrivateJwk };
/** What the session store keeps: the token set and auth method, the DPoP key as a private JWK. */
export type SavedSession = Omit<Session, "dpopKey"> & { readonly dpopJwk: PrivateJwk };

/** A get/set/del store, as the sealed stores implement it. */
export type SavedStore<V> = {
  get(key: string, options?: { readonly signal?: AbortSignal }): Promise<V | undefined>;
  set(key: string, value: V): Promise<void>;
  del(key: string): Promise<void>;
};

/** The key's private JWK; a key without one (never the library's DPoP key) is a programming error. */
function privateJwkOf(key: Key): PrivateJwk {
  const jwk = key.privateJwk;
  if (jwk === undefined) throw new TypeError("DPoP key has no private part");
  return jwk;
}

/** Names a key by the public members of its JWK, the ones RFC 7638 (section 3.2) tells keys apart by. */
const publicPart = (jwk: PrivateJwk | undefined): string =>
  JSON.stringify(["kty", "crv", "x", "y", "n", "e"].map((member) => jwk?.[member] ?? null));
/** The key a stored token set is bound to. Never throws: a set without a readable key is refused where it is loaded. */
export const keyOfSet = (saved: SavedSession): string => publicPart(saved.dpopJwk);
/** The key a restored session signs with, for as long as it lives. */
export const keyOfSession = (session: Pick<OAuthSession, "server">): string =>
  publicPart(session.server.dpopKey.bareJwk);

/** A session the library made outside a sign-in (a member's grant on a community), as the stores keep one. */
export function savedSession(session: Session): SavedSession {
  const { dpopKey, ...rest } = session;
  return { ...rest, dpopJwk: privateJwkOf(dpopKey) };
}

/** The library's session from what `savedSession` made of it, its DPoP key usable again. */
export async function openedSession({ dpopJwk, ...rest }: SavedSession): Promise<Session> {
  return { ...rest, dpopKey: await JoseKey.fromJWK(dpopJwk) };
}

function savedState({ dpopKey, ...rest }: InternalStateData): SavedState {
  return { ...rest, dpopJwk: privateJwkOf(dpopKey) };
}

async function openedState({ dpopJwk, ...rest }: SavedState): Promise<InternalStateData> {
  return { ...rest, dpopKey: await JoseKey.fromJWK(dpopJwk) };
}

/** A store of library values over a store of JSON-safe ones, converted by `save` and `open`. */
function converting<V, S>(
  store: SavedStore<S>,
  { save, open }: { readonly save: (value: V) => S; readonly open: (saved: S) => Promise<V> },
): {
  get(key: string, options?: { signal?: AbortSignal }): Promise<V | undefined>;
  set(key: string, value: V): Promise<void>;
  del(key: string): Promise<void>;
} {
  return {
    async get(key, options) {
      const saved = await store.get(key, options);
      if (saved === undefined) return undefined;
      try {
        return await open(saved);
      } catch (error) {
        // The seal proved the value is what we stored, so a key that does not load is our fault, or our release's. The
        // library would take a TypeError here for bad credentials and delete them.
        throw new StoreError("store.unavailable", { cause: error });
      }
    },
    set: async (key, value) => store.set(key, save(value)),
    del: (key) => store.del(key),
  };
}

/** Whether `did` is known to be hosted elsewhere by now than where `saved` is for. */
export function hasMoved(knownPds: OAuthClientOptions["knownPds"], did: Did, saved: SavedSession): boolean {
  // A set without these is one the library refuses by itself.
  const aud = saved.tokenSet?.aud;
  if (aud === undefined || !URL.canParse(aud)) return false;
  const known = knownPds(did);
  return known !== undefined && known.origin !== new URL(aud).origin;
}

/**
 * The host the library sends `did`'s requests to on `saved`: the one its tokens are for, or, as `followingMoves` has it,
 * the one the account is known to have moved to.
 */
export function serverOf(knownPds: OAuthClientOptions["knownPds"], did: Did, saved: SavedSession): string | undefined {
  return hasMoved(knownPds, did, saved) ? knownPds(did)?.host : URL.parse(saved.tokenSet?.aud)?.host;
}

/**
 * `store`, where the token set of an account known to be hosted elsewhere by now reads as expired. The library sends to
 * the PDS a set was issued for until it renews the set, so without this a member who moved would go on writing to the
 * server they left while their token lasts. The renewal asks for their identity afresh, then goes on at the new PDS, or
 * ends the session when that names another authorization server.
 */
function followingMoves(
  store: SavedStore<SavedSession>,
  knownPds: OAuthClientOptions["knownPds"],
): SavedStore<SavedSession> {
  return {
    async get(did, options) {
      const saved = await store.get(did, options);
      if (saved === undefined || !hasMoved(knownPds, did as Did, saved)) return saved;
      return { ...saved, tokenSet: { ...saved.tokenSet, expires_at: new Date(0).toISOString() } };
    },
    set: (did, value) => store.set(did, value),
    del: (did) => store.del(did),
  };
}

/** WebCrypto's name for each digest the library asks for. */
const DIGEST = { sha256: "SHA-256", sha384: "SHA-384", sha512: "SHA-512" } as const;

/** Keys from @atproto/jwk-jose, randomness and digests from WebCrypto, and the cross-replica lock. */
export function runtimeImplementation(requestLock: RuntimeLock): RuntimeImplementation {
  return {
    createKey: (algs) => JoseKey.generate(algs),
    getRandomValues: (length) => crypto.getRandomValues(new Uint8Array(length)),
    digest: async (data, alg) => new Uint8Array(await crypto.subtle.digest(DIGEST[alg.name], data)),
    requestLock,
  };
}

/** One authoritative metadata document: the SDK adds public inline JWKS from the confidential keyset. */
export function clientMetadata(redirectUri: string) {
  if (new URL(redirectUri).protocol === "https:") {
    const { origin } = new URL(redirectUri);
    return {
      client_id: `${origin}/oauth-client-metadata.json`,
      client_name: "unset",
      client_uri: origin,
      tos_uri: `${origin}/legal/terms`,
      policy_uri: `${origin}/legal/privacy`,
      application_type: "web",
      redirect_uris: [redirectUri],
      scope: SCOPE,
      response_types: ["code"],
      grant_types: ["authorization_code", "refresh_token"],
      dpop_bound_access_tokens: true,
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_signing_alg: "ES256",
    } satisfies OAuthClientMetadataInput;
  }
  return buildAtprotoLoopbackClientMetadata({ scope: SCOPE, redirect_uris: [redirectUri] });
}

/**
 * Imports the owner-provided private JWKS once. Key material imports lazily, so a local sign/verify checks the pair
 * before boot succeeds. No probe JWT leaves this process; errors name only the config key.
 */
async function signingKeys(redirectUri: string, secret: Secret | undefined): Promise<Keyset | undefined> {
  if (new URL(redirectUri).protocol !== "https:" && secret === undefined) return undefined;
  try {
    if (new URL(redirectUri).protocol !== "https:" || secret === undefined) throw new Error();
    const parsed: unknown = JSON.parse(secret.reveal());
    if (typeof parsed !== "object" || parsed === null || !("keys" in parsed) || !Array.isArray(parsed.keys))
      throw new Error();
    if (parsed.keys.length === 0) throw new Error();
    const keys = await Promise.all(
      parsed.keys.map(async (jwk: unknown) => {
        if (typeof jwk !== "object" || jwk === null || Array.isArray(jwk)) throw new Error();
        const imported = await JoseKey.fromJWK(jwk as Record<string, unknown>);
        if (
          !imported.isPrivate ||
          !imported.kid ||
          !imported.algorithms.includes("ES256") ||
          (imported.keyOps && !imported.keyOps.includes("sign"))
        )
          throw new Error();
        // A P-256 key without alg/key_ops is also eligible for ECDH in the SDK. This keyset only signs assertions.
        const key = await JoseKey.fromJWK({ ...imported.privateJwk, alg: "ES256", key_ops: ["sign"] });
        const publicJwk = key.publicJwk;
        if (!publicJwk || publicJwk.kty !== "EC" || publicJwk.crv !== "P-256") throw new Error();
        const proof = await key.createJwt({ alg: "ES256" }, {});
        await (await JoseKey.fromJWK(publicJwk)).verifyJwt(proof);
        return key;
      }),
    );
    const keyset = new Keyset(keys, ["ES256"]);
    if (!keyset.find({ usage: "sign", alg: "ES256" })) throw new Error();
    return keyset;
  } catch {
    throw new ConfigError([{ key: "ATPROTO_OAUTH_KEYSET", reason: "invalid" }]);
  }
}

/** Allowlist public coordinates at the adapter boundary; no private JWK or library object leaves with metadata. */
function publicMetadata(client: OAuthClient): OAuthClientMetadata {
  const metadata = client.clientMetadata;
  if (metadata.token_endpoint_auth_method !== "none" && metadata.token_endpoint_auth_method !== "private_key_jwt")
    throw new Error("unsupported OAuth client authentication");
  return {
    client_id: metadata.client_id,
    application_type: metadata.application_type,
    ...(metadata.client_name === undefined ? {} : { client_name: metadata.client_name }),
    ...(metadata.client_uri === undefined ? {} : { client_uri: metadata.client_uri }),
    ...(metadata.tos_uri === undefined ? {} : { tos_uri: metadata.tos_uri }),
    ...(metadata.policy_uri === undefined ? {} : { policy_uri: metadata.policy_uri }),
    redirect_uris: [...metadata.redirect_uris],
    scope: SCOPE,
    response_types: ["code"],
    grant_types: ["authorization_code", "refresh_token"],
    dpop_bound_access_tokens: true,
    token_endpoint_auth_method: metadata.token_endpoint_auth_method,
    ...(metadata.token_endpoint_auth_method === "private_key_jwt"
      ? {
          token_endpoint_auth_signing_alg: "ES256" as const,
          jwks: {
            keys: client.jwks.keys.map((key) => {
              if (key.kty !== "EC" || key.crv !== "P-256" || !key.kid) throw new Error("invalid public OAuth key");
              return {
                kty: "EC" as const,
                crv: "P-256" as const,
                alg: "ES256" as const,
                kid: key.kid,
                x: key.x,
                y: key.y,
                ...(key.nbf === undefined ? {} : { nbf: key.nbf }),
                ...(key.exp === undefined ? {} : { exp: key.exp }),
                ...(key.revoked === undefined ? {} : { revoked: { revoked_at: key.revoked.revoked_at } }),
              };
            }),
          },
        }
      : {}),
  };
}

/** A grant the authorization server has just given, held in this process only: nothing stored has changed for it. */
export type NewGrant = {
  /** The account the server vouched for: the token's `sub`, checked by the library against its DID document. */
  readonly did: string;
  /** The grant as the session store keeps one. */
  saved(): SavedSession;
  /** A request to the member's PDS with this grant. */
  fetchHandler(path: `/${string}`, init: RequestInit): Promise<Response>;
  /** Ends this grant at the server, and no other. */
  end(): Promise<void>;
};

/** Why the library dropped a token set, as one fixed word for the log line. */
function deletedBecause(cause: unknown): "revoked" | "refresh_failed" | "invalid" | "other" {
  if (cause instanceof TokenRevokedError) return "revoked";
  if (cause instanceof TokenRefreshError) return "refresh_failed";
  if (cause instanceof TokenInvalidError) return "invalid";
  return "other";
}

export type OAuthClientOptions = {
  /** Web's public HTTPS callback, or `http://127.0.0.1:<port>/auth/callback` in local development. */
  readonly redirectUri: string;
  readonly signingKeyset?: Secret;
  readonly stateStore: SavedStore<SavedState>;
  readonly sessionStore: SavedStore<SavedSession>;
  /** A lease (src/libs/postgres/work-lease.ts createRequestLock), so two replicas never spend one refresh. */
  readonly requestLock: RuntimeLock;
  /**
   * The lock for unset's grants on communities (`clientFor`), outside any member's sign-in scope: an erasure revokes
   * them while it holds the member's own. Defaults to `requestLock`.
   */
  readonly groupLock?: RuntimeLock;
  /** The egress guard's libraryFetch: the `atproto` policy. */
  readonly fetch: Fetch;
  /** identity.ts `oauth`: at most minutes old when a sign-in starts, fresh whenever a token's `sub` is checked. */
  readonly identityResolver: Identity["oauth"];
  /** identity.ts `knownPds`: where an account's repo was minutes ago, if this process has looked. */
  readonly knownPds: Identity["knownPds"];
  readonly log: Logger;
};

/**
 * Builds the client. `onSessionDeleted` writes nothing and ends no app session: it logs the reason word only.
 */
export async function createOAuthClient(options: OAuthClientOptions) {
  const onSessionDeleted = (_sub: string, cause: unknown): void => {
    options.log.info("oauth.session_deleted", { reason: deletedBecause(cause) });
  };
  const keyset = await signingKeys(options.redirectUri, options.signingKeyset);
  const build = (
    sessionStore: SavedStore<SavedSession>,
    requestLock: RuntimeLock,
    hooks: { readonly onSessionDeleted?: typeof onSessionDeleted } = { onSessionDeleted },
    fetch: Fetch = options.fetch,
  ) =>
    new OAuthClient({
      responseMode: "query",
      clientMetadata: clientMetadata(options.redirectUri),
      ...(keyset ? { keyset } : {}),
      stateStore: converting(options.stateStore, { save: savedState, open: openedState }),
      sessionStore: converting(followingMoves(sessionStore, options.knownPds), {
        save: savedSession,
        open: openedSession,
      }),
      runtimeImplementation: runtimeImplementation(requestLock),
      // The library's Fetch type is Bun's `typeof fetch`, which adds `preconnect`; it does nothing here, since it would
      // open a socket outside the guard. boundMemberFetch counts the response before the library parses it.
      fetch: Object.assign(writeCheckedFetch(boundMemberFetch(fetch)), {
        preconnect: () => undefined,
      }),
      identityResolver: options.identityResolver,
      allowHttp: false,
      ...hooks,
    });
  const client = build(options.sessionStore, options.requestLock);
  /**
   * The same client over another store: unset's grants on communities through one member (group-grants.ts), keyed by
   * group DID, which must never share the members' own store.
   */
  const clientFor = (sessionStore: SavedStore<SavedSession>) =>
    build(sessionStore, options.groupLock ?? options.requestLock);
  /** A client whose grant lives in `held`, in this process, and ends with it. */
  const inMemory = (held: { now?: SavedSession | undefined; last?: SavedSession }, fetch?: Fetch) =>
    build(
      {
        get: () => Promise.resolve(held.now),
        set: (_did, value) => {
          held.now = held.last = value;
          return Promise.resolve();
        },
        del: () => {
          held.now = undefined;
          return Promise.resolve();
        },
      },
      async (_name, fn) => fn(),
      {},
      fetch,
    );
  /**
   * Ends `saved` at its server, or throws when the server did not say that it did: the library's `revoke` hides that
   * (oauth-server-agent.js). What is stored for the account stays.
   */
  async function endSaved(did: string, saved: SavedSession): Promise<void> {
    let ended = false;
    const watched: Fetch = async (input, init) => {
      const response = await options.fetch(input, init);
      // The revocation is the one POST, sent again when the server wants another DPoP nonce.
      if ((init?.method ?? (input instanceof Request ? input.method : "GET")) === "POST") ended = response.ok;
      return response;
    };
    await inMemory({ now: saved }, watched).revoke(did);
    if (!ended) throw new Error("the server did not end the grant");
  }
  /**
   * Completes an authorization without storing what it brings. The library's own `callback` ends the account's previous
   * grant first and stores the new one before anyone could refuse it (@atproto/oauth-client 0.11.1 oauth-client.js), so
   * it runs over an empty store here, and the caller stores the grant once it is accepted.
   */
  async function exchange(query: URLSearchParams): Promise<NewGrant> {
    const held: Parameters<typeof inMemory>[0] = {};
    const { session } = await inMemory(held).callback(query);
    return {
      did: session.did,
      saved() {
        if (held.now === undefined) throw new Error("the new grant has ended");
        return held.now;
      },
      fetchHandler: (path, init) => session.fetchHandler(path, init),
      // The library drops a grant whose token the PDS refuses, without ending it at the server.
      end: async () => {
        if (held.last !== undefined) await endSaved(session.did, held.last);
      },
    };
  }
  return { client, metadata: publicMetadata(client), onSessionDeleted, clientFor, exchange, endSaved };
}
