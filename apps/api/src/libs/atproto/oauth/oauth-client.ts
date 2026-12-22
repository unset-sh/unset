// The one atproto OAuth client. DPoP-bound tokens; state and token sets live in the sealed Postgres stores
// (postgres/oauth-stores.ts); a refresh is serialised across replicas by the advisory lock; every request goes through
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
import type { Did } from "../../../domains/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { StoreError } from "../../../shared/store-error.ts";
import { ConfigError, type Secret } from "@unset-sh/server-kit";
import type { OAuthClientMetadata } from "../../../modules/session/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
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

/** A store of library values over a store of JSON-safe ones: the DPoP key crosses as a JWK. */
function withJwk<V extends { dpopKey: Key }, S extends { dpopJwk: PrivateJwk }>(
  store: SavedStore<S>,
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
        const { dpopJwk, ...rest } = saved;
        return { ...rest, dpopKey: await JoseKey.fromJWK(dpopJwk) } as unknown as V;
      } catch (error) {
        // The seal proved the value is what we stored, so a key that does not load is our fault, or our release's. The
        // library would take a TypeError here for bad credentials and delete them.
        throw new StoreError("store.unavailable", { cause: error });
      }
    },
    async set(key, value) {
      const { dpopKey, ...rest } = value;
      await store.set(key, { ...rest, dpopJwk: privateJwkOf(dpopKey) } as unknown as S);
    },
    del: (key) => store.del(key),
  };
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
      // A set without these is one the library refuses by itself.
      const aud = saved?.tokenSet?.aud;
      if (saved === undefined || aud === undefined || !URL.canParse(aud)) return saved;
      const known = knownPds(did as Did);
      if (known === undefined || known.origin === new URL(aud).origin) return saved;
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
  /** The advisory lock (src/libs/postgres/lock.ts createRequestLock), so two replicas never spend one refresh. */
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
 * Builds the client. The library fires `onSessionDeleted` on every callback (it revokes the previous set first, even
 * when there was none) and on sign-out, so the hook writes nothing and ends no app session: that would sign a member
 * out of every other browser at each login. It logs the reason word only.
 */
export async function createOAuthClient(options: OAuthClientOptions) {
  const onSessionDeleted = (_sub: string, cause: unknown): void => {
    options.log.info("oauth.session_deleted", { reason: deletedBecause(cause) });
  };
  const keyset = await signingKeys(options.redirectUri, options.signingKeyset);
  const build = (sessionStore: SavedStore<SavedSession>, requestLock: RuntimeLock) =>
    new OAuthClient({
      responseMode: "query",
      clientMetadata: clientMetadata(options.redirectUri),
      ...(keyset ? { keyset } : {}),
      stateStore: withJwk<InternalStateData, SavedState>(options.stateStore),
      sessionStore: withJwk<Session, SavedSession>(followingMoves(sessionStore, options.knownPds)),
      runtimeImplementation: runtimeImplementation(requestLock),
      // The library's Fetch type is Bun's `typeof fetch`, which adds `preconnect`; it does nothing here, since it would
      // open a socket outside the guard. boundAtprotoFetch counts the response before the library parses it.
      fetch: Object.assign(writeCheckedFetch(boundAtprotoFetch(options.fetch)), {
        preconnect: () => undefined,
      }),
      identityResolver: options.identityResolver,
      allowHttp: false,
      onSessionDeleted,
    });
  const client = build(options.sessionStore, options.requestLock);
  /**
   * The same client over another store: unset's grants on communities through one member (group-grants.ts), keyed by
   * group DID, which must never share the members' own store.
   */
  const clientFor = (sessionStore: SavedStore<SavedSession>) =>
    build(sessionStore, options.groupLock ?? options.requestLock);
  return { client, metadata: publicMetadata(client), onSessionDeleted, clientFor };
}
