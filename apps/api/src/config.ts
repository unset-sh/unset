// The backend process's configuration: the keys every entrypoint has (UNSET_ENV, UNSET_SERVICE, UNSET_COMMIT,
// LISTEN_PORT) and those of each dependency it builds. A missing or invalid key refuses boot (exit 78). Secrets come
// only from `<KEY>_FILE` files, which the operator places.
import { authSecretsFile } from "./adapters/auth/secrets.ts";
import { ed25519KeyFile, requiredEd25519KeyFile } from "./adapters/chat-server/index.ts";
import { LOCAL_PLC_ORIGIN } from "./adapters/egress/index.ts";
import { openFgaFields } from "./adapters/openfga/index.ts";
import { poolFields, postgresFields } from "./adapters/postgres/config.ts";
import { sealFields } from "@unset-sh/seal";
import {
  type Config,
  defineEntrypointConfig,
  type Field,
  int,
  list,
  optionalSecretFile,
  optionalUrl,
  origin,
  secretFile,
  str,
  url,
  withRule,
} from "@unset-sh/server-kit";

/** https anywhere, or plain http to exactly the in-stack PLC directory (adapters/egress `localPlc`). */
const anyPlcUrl = url({ protocols: ["http:", "https:"], default: "https://plc.directory/" });
const plcUrl: Field<string> = {
  ...anyPlcUrl,
  parse: (raw) => {
    const href = anyPlcUrl.parse(raw);
    return href?.startsWith("https:") || href === `${LOCAL_PLC_ORIGIN}/` ? href : undefined;
  },
  allowed: `https:, or ${LOCAL_PLC_ORIGIN}`,
};

const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const internalHostsHold = (config: Readonly<Record<string, unknown>>): boolean =>
  config.UNSET_ENV === "dev" || config.UNSET_ENV === "test" || (config.INTERNAL_HOSTS as readonly string[]).length <= 1;

/** A From address: `name@host`, or `Name <name@host>`, with no line break. */
const MAIL_FROM = /^(?:[^<>\r\n]{1,64} <[^\s@<>]+@[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+)$/;
const mailHolds = (config: Readonly<Record<string, unknown>>): boolean =>
  (config.MAIL_SMTP_URL === undefined) === (config.MAIL_FROM === undefined);

/**
 * Local development uses atproto's loopback exception; a deployed client has an HTTPS origin and signing keyset. Web
 * may be on localhost, which passkeys need; its OAuth callback is then on 127.0.0.1 (oauthRedirectUri).
 */
const LOOPBACK_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost):[0-9]{1,5}$/;

/**
 * Web's OAuth callback. atproto's loopback client may not name localhost in a redirect URI (RFC 8252 §8.3), so a localhost web is called back on 127.0.0.1, which web sends on to localhost.
 */
export const oauthRedirectUri = (webOrigin: string): string =>
  `${webOrigin.replace(/^http:\/\/localhost:/, "http://127.0.0.1:")}/auth/callback`;
const oauthHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const origin = String(config.WEB_ORIGIN);
  if (origin.startsWith("https:") && URL.canParse(origin))
    return new URL(origin).port === "" && config.ATPROTO_OAUTH_KEYSET !== undefined;
  return (
    (config.UNSET_ENV === "dev" || config.UNSET_ENV === "test") &&
    LOOPBACK_ORIGIN.test(origin) &&
    config.ATPROTO_OAUTH_KEYSET === undefined
  );
};

/**
 * The internal API's TLS (mutual TLS with its callers, staging included): backend's server certificate and key, and
 * the CA that signs its callers' client certificates; web, chat-door and the plugin worker each present one. Each is
 * a PEM file named by `<KEY>_FILE`, made with unset-sh/deployment's scripts/internal-tls.sh. All three or none; none
 * only where UNSET_ENV is dev or test, which serve plain HTTP.
 */
const TLS_KEYS = ["INTERNAL_TLS_CERT", "INTERNAL_TLS_KEY", "INTERNAL_TLS_CLIENT_CA"] as const;
const tlsHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = TLS_KEYS.filter((key) => config[key] !== undefined).length;
  return set === TLS_KEYS.length || (set === 0 && (config.UNSET_ENV === "dev" || config.UNSET_ENV === "test"));
};
const tlsFields = {
  INTERNAL_TLS_CERT: withRule(optionalSecretFile({ minBytes: 64 }), tlsHolds),
  INTERNAL_TLS_KEY: withRule(optionalSecretFile({ minBytes: 64 }), tlsHolds),
  INTERNAL_TLS_CLIENT_CA: withRule(optionalSecretFile({ minBytes: 64 }), tlsHolds),
};

/** A Valkey ACL user name (https://valkey.io/topics/acl/); `default` is the user `requirepass` sets. */
const VALKEY_USER = /[a-z][a-z0-9-]{0,63}/;

/**
 * Picture uploads (domains/image/upload.ts): the image worker's origin and the CA that signed its certificate, and
 * the Valkey that keeps drafts. All optional together: with none, uploads answer `uploads_off`. The worker is
 * https with its CA outside dev and test, and the API shows INTERNAL_TLS_CERT and _KEY as its client certificate.
 */
const uploadsHold = (config: Readonly<Record<string, unknown>>): boolean => {
  const dev = config.UNSET_ENV === "dev" || config.UNSET_ENV === "test";
  const worker = config.IMAGE_WORKER_URL;
  const valkey = config.VALKEY_URL;
  if (worker === undefined && valkey === undefined) {
    return (
      config.IMAGE_WORKER_CA === undefined && config.VALKEY_PASSWORD === undefined && config.VALKEY_TLS_CA === undefined
    );
  }
  if (typeof worker !== "string" || typeof valkey !== "string") return false;
  const workerTls =
    worker.startsWith("https:") && config.IMAGE_WORKER_CA !== undefined && config.INTERNAL_TLS_CERT !== undefined;
  const valkeyTls = valkey.startsWith("rediss:");
  return (
    (workerTls || (dev && config.IMAGE_WORKER_CA === undefined)) &&
    (dev || config.VALKEY_PASSWORD !== undefined) &&
    (valkeyTls || config.VALKEY_TLS_CA === undefined)
  );
};
const uploadFields = {
  IMAGE_WORKER_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), uploadsHold),
  IMAGE_WORKER_CA: withRule(optionalSecretFile({ minBytes: 64 }), uploadsHold),
  IMAGE_WORKER_TIMEOUT_MS: int({ min: 1_000, max: 60_000, default: 30_000 }),
  VALKEY_URL: withRule(optionalUrl({ protocols: ["redis:", "rediss:"] }), uploadsHold),
  VALKEY_PASSWORD: withRule(optionalSecretFile({ minBytes: 32 }), uploadsHold),
  VALKEY_TLS_CA: withRule(optionalSecretFile({ minBytes: 64 }), uploadsHold),
  VALKEY_TIMEOUT_MS: int({ min: 10, max: 5_000, default: 1_000 }),
  /**
   * The Valkey that keeps what a restart must not lose, the plugin event stream and run tokens, apart from the cache
   * at VALKEY_URL (deploy/services/valkey). Same CA and scheme; its own ACL user (VALKEY_QUEUE_USER) and password
   * (VALKEY_QUEUE_PASSWORD), never in the URL. Unset: both live at VALKEY_URL.
   */
  VALKEY_QUEUE_URL: withRule(
    optionalUrl({ protocols: ["redis:", "rediss:"] }),
    (config) =>
      config.VALKEY_QUEUE_URL === undefined ||
      (typeof config.VALKEY_URL === "string" &&
        new URL(config.VALKEY_URL).protocol === new URL(String(config.VALKEY_QUEUE_URL)).protocol),
  ),
  VALKEY_QUEUE_USER: str({ pattern: VALKEY_USER, default: "default" }),
  VALKEY_QUEUE_PASSWORD: withRule(optionalSecretFile({ minBytes: 32 }), (config) =>
    config.VALKEY_QUEUE_URL === undefined
      ? config.VALKEY_QUEUE_PASSWORD === undefined
      : config.UNSET_ENV === "dev" || config.UNSET_ENV === "test" || config.VALKEY_QUEUE_PASSWORD !== undefined,
  ),
};

/**
 * Chat (the homeserver and the door on unset.cc): Synapse's client API on the internal network, the key that signs
 * the sign-in tickets the door forwards and the API's own server tickets, and the door's public key for its lookups.
 * All three or none; with none, a ticket answers `chat_unavailable`.
 */
const chatHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = [config.CHAT_SERVER_URL, config.CHAT_TICKET_SIGNING_KEY, config.CHAT_DOOR_PUBLIC_KEY];
  return set.every((value) => value === undefined) || set.every((value) => value !== undefined);
};
/** The chat media bucket's address and the API's delete-only key to it: all three with chat, since Synapse always keeps files there, or none without. */
const authSecretHolds = (config: Readonly<Record<string, unknown>>): boolean =>
  config.BETTER_AUTH_SECRET !== undefined || config.BETTER_AUTH_SECRETS !== undefined;
const chatMediaHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = [config.CHAT_MEDIA_URL, config.CHAT_MEDIA_ACCESS_KEY, config.CHAT_MEDIA_SECRET_KEY];
  return set.every((value) => (value === undefined) === (config.CHAT_SERVER_URL === undefined));
};
const pluginsHold = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = [
    config.PLUGIN_RUNNER_URL,
    config.PLUGIN_STORE_URL,
    config.PLUGIN_STORE_ACCESS_KEY,
    config.PLUGIN_STORE_SECRET_KEY,
  ];
  return set.every((value) => value === undefined) || set.every((value) => value !== undefined);
};
/** The API's key to plugins' stored values: both or neither, and only with the package store, whose RustFS it uses. */
const pluginDataHolds = (config: Readonly<Record<string, unknown>>): boolean =>
  (config.PLUGIN_DATA_ACCESS_KEY === undefined) === (config.PLUGIN_DATA_SECRET_KEY === undefined) &&
  (config.PLUGIN_DATA_ACCESS_KEY === undefined || config.PLUGIN_STORE_URL !== undefined);
/** A raw Ed25519 public key, base64url: 32 bytes are 43 characters. */
const rawPublicKey: Field<string | undefined> = { ...str({ pattern: /[A-Za-z0-9_-]{43}/ }), optional: true };
/** Our Ozone and its moderation DID, which the picture check trusts labels from: both or neither. */
const ozoneHolds = (config: Readonly<Record<string, unknown>>): boolean =>
  (config.OZONE_URL === undefined) === (config.OZONE_DID === undefined);
const ozoneFields = {
  /** Ozone inside the stack (deploy/services/ozone), http://ozone:3000. Unset, pictures are checked only on test origins. */
  OZONE_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), ozoneHolds),
  /** The moderation account's DID (OZONE_SERVER_DID): the only source of labels the picture check believes. */
  OZONE_DID: withRule({ ...str({ pattern: /did:(plc:[a-z2-7]{24}|web:[a-z0-9.-]+)/ }), optional: true }, ozoneHolds),
  /**
   * `skip` on a stack whose accounts are all test accounts (staging): with no Ozone, pictures go unchecked there.
   * Loopback and `.test` origins need no flag. Refused beside an Ozone, which always checks.
   */
  PICTURE_CHECK: withRule(
    { ...str({ pattern: /skip/ }), optional: true } as Field<string | undefined>,
    (config) => config.PICTURE_CHECK === undefined || config.OZONE_URL === undefined,
  ),
};

/** The classifier and the labels that flag: both or neither. */
const classifierHolds = (config: Readonly<Record<string, unknown>>): boolean =>
  (config.TEXT_CLASSIFIER_URL === undefined) === ((config.TEXT_CLASSIFIER_LABELS as readonly string[]).length === 0);
const LABEL = str({ pattern: /[A-Za-z0-9_/ -]{1,64}/ });
const textSafetyFields = {
  /**
   * The known-abuse address and term list file the operator places (domains/text-safety/lists.ts). Unset, no address
   * is refused and no term flagged; a file that does not load refuses the start.
   */
  TEXT_SAFETY_LISTS: { ...str({ pattern: /\/[^\0]{1,4095}/ }), optional: true } as Field<string | undefined>,
  /** The self-hosted text classifier (Text Embeddings Inference) inside the stack. Unset, text is not classified. */
  TEXT_CLASSIFIER_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), classifierHolds),
  /** The score, in percent, at which a label sends the text to review. */
  TEXT_CLASSIFIER_THRESHOLD: int({ min: 50, max: 100, default: 80 }),
  /** The model's labels that send text to review, such as `toxic`. Required with the classifier. */
  TEXT_CLASSIFIER_LABELS: withRule(list(LABEL, { default: [] }), classifierHolds),
  /** The model's labels for sexual content involving minors, which flag and report as child safety. */
  TEXT_CLASSIFIER_CHILD_LABELS: list(LABEL, { default: [] }),
};

/** The known-abuse screen's hash list and the key its evidence packages are sealed to: both or neither. */
const screenHolds = (config: Readonly<Record<string, unknown>>): boolean =>
  (config.PICTURE_HASH_LIST === undefined) === (config.EVIDENCE_PUBLIC_KEY === undefined);
const screenFields = {
  /**
   * The PDQ hash list every new picture is matched against (domains/image/safety.ts): one hash per line, optionally
   * followed by the list's name. Read at start; a damaged file stops the API. Unset, only test origins take uploads.
   */
  PICTURE_HASH_LIST: withRule(
    { ...str({ pattern: /\/[A-Za-z0-9._/-]+/ }), optional: true } as Field<string | undefined>,
    screenHolds,
  ),
  /**
   * The raw X25519 public key, base64url, that evidence packages are sealed to (domains/image/evidence.ts). Its private
   * half is kept offline by Alex and never by any service.
   */
  EVIDENCE_PUBLIC_KEY: withRule(rawPublicKey, screenHolds),
};

const chatFields = {
  /** Synapse's client listener, http://synapse:8008 on network `chat`. */
  CHAT_SERVER_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), chatHolds),
  CHAT_TICKET_SIGNING_KEY: withRule(ed25519KeyFile(), chatHolds),
  /**
   * The erase key (kid `erase`), whose public half Synapse holds as chat_erase_public_key: it signs only the deactivation
   * that deletes a member's chat account. Unset, account deletion stops for a member who has chat.
   */
  CHAT_ERASE_SIGNING_KEY: ed25519KeyFile(),
  /** The door's raw Ed25519 public key, base64url (key id `door`): it signs the lookups and Log outs it asks. */
  CHAT_DOOR_PUBLIC_KEY: withRule(rawPublicKey, chatHolds),
  /**
   * The chat page's public origin (https://unset.cc), the only origin a chat unlock with an unset.sh passkey may be
   * made at (adapters/auth/chat-unlock.ts). Unset, chat unlocks only with its own chat passkeys.
   */
  CHAT_ORIGIN: optionalUrl({ protocols: ["https:", "http:"] }),
  /** The door's internal count port; unset, the count is null. */
  CHAT_DOOR_COUNT_URL: optionalUrl({ protocols: ["http:", "https:"] }),
  /**
   * RustFS holding Synapse's synapse-media bucket (http://rustfs:9000), and the API's `synapse-media-deleter` key to it,
   * which only deletes (deploy/services/synapse/media-deleter-policy.json). Unset, a member's files cannot be deleted,
   * so deleting a message with a file, "Delete my message history" and erasing a member with chat answer unavailable.
   */
  CHAT_MEDIA_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), chatMediaHolds),
  CHAT_MEDIA_ACCESS_KEY: withRule(optionalSecretFile({ minBytes: 3 }), chatMediaHolds),
  CHAT_MEDIA_SECRET_KEY: withRule(optionalSecretFile({ minBytes: 8 }), chatMediaHolds),
};

export const backendConfig = defineEntrypointConfig("backend", {
  ...postgresFields,
  ...poolFields,
  // Better Auth's own pool, as `backend_auth` (migration 0002), on the same server and database.
  PG_AUTH_USER: str({ pattern: /[a-z_][a-z0-9_]{0,62}/, default: "backend_auth" }),
  PG_AUTH_PASSWORD: secretFile({ minBytes: 16 }),
  PG_AUTH_POOL_MAX: int({ min: 1, max: 20, default: 5 }),
  /** The advisory lock's own pool (lock.ts), so waiting on a lock never takes a connection from queries. */
  LOCK_POOL_MAX: int({ min: 1, max: 20, default: 4 }),
  ...sealFields,
  ...openFgaFields,
  /**
   * Better Auth's versioned secrets, current first (adapters/auth/secrets.ts): the current signs session tokens and
   * encrypts, the rest still decrypt. A new current version signs every member out.
   */
  BETTER_AUTH_SECRETS: withRule(authSecretsFile(), authSecretHolds),
  /** The single secret from before BETTER_AUTH_SECRETS; beside it, only opens data encrypted before versioning. */
  BETTER_AUTH_SECRET: withRule(optionalSecretFile({ minBytes: 32 }), authSecretHolds),
  WEB_ORIGIN: withRule(origin({ protocols: ["http:", "https:"] }), oauthHolds),
  /** Private ES256 JWKS, placed by the operator; only API reads it. The adapter validates every key before serving. */
  ATPROTO_OAUTH_KEYSET: withRule(optionalSecretFile({ minBytes: 64 }), oauthHolds),
  /**
   * unset's own #atproto key, secp256k1 as 64 hex characters (adapters/atproto/service-identity.ts): the key of
   * did:web at WEB_ORIGIN's host, which signs the admissions a group host takes to let a member found a community.
   * Unset, unset has no service identity and no one founds a community through it.
   */
  SERVICE_SIGNING_KEY: optionalSecretFile({ minBytes: 64 }),
  /**
   * The community host (bluesky-social/group-host, https://groups.staging.unset.ac), whose service DID is did:web of
   * its host. It needs SERVICE_SIGNING_KEY, which signs the admissions it takes from unset. Unset, no one founds a
   * community through unset.
   */
  /**
   * The PDS where "Create an account" sends a new member (prompt=create, which its OAuth metadata must list in
   * prompt_values_supported). Unset leaves sign-up closed without it.
   */
  SIGN_UP_SERVER: optionalUrl({ protocols: ["https:"] }),
  GROUP_HOST_URL: withRule(
    optionalUrl({ protocols: ["https:"] }),
    (config) => config.GROUP_HOST_URL === undefined || config.SERVICE_SIGNING_KEY !== undefined,
  ),
  PLC_URL: plcUrl,
  /**
   * Hostnames the egress guard lets resolve to private addresses: a PDS and PLC directory inside a dev stack
   * (deploy/services/pds). Anywhere else, at most one: our own PDS, reached inside the stack rather than out and back
   * through the public edge.
   */
  INTERNAL_HOSTS: withRule(list(str({ pattern: HOSTNAME }), { default: [] }), internalHostsHold),
  IDENTITY_HTTP_TIMEOUT_MS: int({ min: 100, max: 30_000, default: 5_000 }),
  IDENTITY_DNS_TIMEOUT_MS: int({ min: 100, max: 30_000, default: 3_000 }),
  DID_DOC_CACHE_TTL_S: int({ min: 1, max: 3_600, default: 300 }),
  DID_DOC_CACHE_MAX: int({ min: 1, max: 100_000, default: 10_000 }),
  // The handle shown with a profile is cached once checked both ways (domains/identity/verify-handle.ts).
  HANDLE_VERIFY_TTL_S: int({ min: 1, max: 3_600, default: 600 }),
  HANDLE_INVALID_TTL_S: int({ min: 1, max: 3_600, default: 60 }),
  HANDLE_CACHE_MAX: int({ min: 1, max: 100_000, default: 10_000 }),
  ...tlsFields,
  ...uploadFields,
  ...chatFields,
  ...ozoneFields,
  ...textSafetyFields,
  ...screenFields,
  /**
   * Where confirmation codes are mailed from: an SMTP URL in a file (it holds the provider's key; adapters/mail
   * `parseSmtpUrl`) and the From address. Both or neither; unset, email codes answer `mail_unavailable`. In dev and
   * test the URL may be a catcher with no login or TLS, such as Mailpit (`smtp://mailpit:1025`).
   */
  MAIL_SMTP_URL: withRule(optionalSecretFile({ minBytes: 8 }), mailHolds),
  MAIL_FROM: withRule({ ...str({ pattern: MAIL_FROM }), optional: true } as Field<string | undefined>, mailHolds),
  /**
   * The plugin runner (apps/plugin-runner), the package store (RustFS bucket plugin-packages) with the API's read-only
   * key, and the packages Core offers, each by the SHA-256 of its index. All four or none; unset, no plugin is offered.
   */
  PLUGIN_RUNNER_URL: withRule(optionalUrl({ protocols: ["http:"] }), pluginsHold),
  PLUGIN_STORE_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), pluginsHold),
  PLUGIN_STORE_ACCESS_KEY: withRule(optionalSecretFile({ minBytes: 3 }), pluginsHold),
  PLUGIN_STORE_SECRET_KEY: withRule(optionalSecretFile({ minBytes: 8 }), pluginsHold),
  /**
   * The API's key to plugins' stored values (RustFS bucket plugin-data, deploy/services/plugin-data), at
   * PLUGIN_STORE_URL. Both or neither; unset, a plugin's storage calls answer `unavailable`.
   */
  PLUGIN_DATA_ACCESS_KEY: withRule(optionalSecretFile({ minBytes: 3 }), pluginDataHolds),
  PLUGIN_DATA_SECRET_KEY: withRule(optionalSecretFile({ minBytes: 8 }), pluginDataHolds),
  PLUGIN_PACKAGES: list(str({ pattern: /^[0-9a-f]{64}$/ }), { default: [] }),
  /**
   * The plugin worker's raw Ed25519 public key, base64url (key id `plugin-worker`): it signs the envelope that opens its
   * session (modules/plugin-worker). Unset, or without Valkey or plugins, the worker's routes answer `plugin_worker_off`.
   */
  PLUGIN_WORKER_PUBLIC_KEY: rawPublicKey,
  /** The plugin runner's calls to Core (server/serve.ts `servePluginCalls`), when plugins are configured. */
  PLUGIN_CALLS_PORT: int({ min: 1024, max: 65535, default: 8082 }),
  /**
   * The key the picture proxy checks links with (src/picture-proxy.ts, the same file). Unset, search results carry no
   * proxied pictures and show only what SearXNG relays or the member lets other sites send.
   */
  PICTURE_PROXY_KEY: optionalSecretFile({ minBytes: 32 }),
  SPACE_NOTIFY_KEY: optionalSecretFile({ minBytes: 32 }),
  /** Our SearXNG (deploy/services/searxng), inside the stack. Unset, web search answers `search_unavailable`. */
  SEARXNG_URL: optionalUrl({ protocols: ["http:", "https:"] }),
  /**
   * Unset's own accounts, by DID: they carry the official badge and may use the reserved names
   * (domains/identity/reserved-names.ts). Empty, no account is official.
   */
  OFFICIAL_ACCOUNTS: list(str({ pattern: /^did:(?:plc:[a-z2-7]{24}|web:[a-z0-9.-]+)$/ }), { default: [] }),
  /**
   * The moderation service members' reports go to (Ozone's DID, the local OZONE_SERVER_DID). Unset, reporting answers
   * `reports_unavailable`.
   */
  MODERATION_SERVICE_DID: {
    ...str({ pattern: /^did:(?:plc:[a-z2-7]{24}|web:[a-z0-9.-]+)$/ }),
    optional: true,
  } as Field<string | undefined>,
  /** The image's health probe: plain HTTP on 127.0.0.1 inside the container (server-kit `probeAnswer`). */
  PROBE_PORT: int({ min: 1024, max: 65535, default: 8081 }),
});

/** @public */
export type BackendConfig = Config<typeof backendConfig.fields>;

/**
 * The cache for kept proxy pictures: RustFS (http://rustfs:9000) and the proxy's `picture-cache-writer` key, which
 * reads and writes the picture-cache bucket alone. All three or none; with none, kept pictures are fetched every time.
 */
const pictureCacheHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = [config.PICTURE_CACHE_URL, config.PICTURE_CACHE_ACCESS_KEY, config.PICTURE_CACHE_SECRET_KEY];
  return set.every((value) => value === undefined) || set.every((value) => value !== undefined);
};
/** The proxy's client certificate to the worker: both files or neither, and both outside dev and test. */
const proxyTlsHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const dev = config.UNSET_ENV === "dev" || config.UNSET_ENV === "test";
  const set = [config.INTERNAL_TLS_CERT, config.INTERNAL_TLS_KEY, config.IMAGE_WORKER_CA];
  const all = set.every((value) => value !== undefined);
  return all ? String(config.IMAGE_WORKER_URL).startsWith("https:") : dev && set.every((v) => v === undefined);
};

/**
 * The picture proxy (src/picture-proxy.ts), run from this image as its own service. It holds the link key it shares
 * with the API, its own client certificate to the image worker and the cache key: no database role, session or
 * member's key.
 */
export const pictureProxyConfig = defineEntrypointConfig("picture-proxy", {
  /** The HMAC key the API signs proxy links with (domains/picture-proxy/link.ts): 32 random bytes or more. */
  PICTURE_PROXY_KEY: secretFile({ minBytes: 32 }),
  IMAGE_WORKER_URL: withRule(url({ protocols: ["http:", "https:"] }), proxyTlsHolds),
  IMAGE_WORKER_CA: withRule(optionalSecretFile({ minBytes: 64 }), proxyTlsHolds),
  IMAGE_WORKER_TIMEOUT_MS: int({ min: 1_000, max: 60_000, default: 30_000 }),
  INTERNAL_TLS_CERT: withRule(optionalSecretFile({ minBytes: 64 }), proxyTlsHolds),
  INTERNAL_TLS_KEY: withRule(optionalSecretFile({ minBytes: 64 }), proxyTlsHolds),
  PICTURE_CACHE_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), pictureCacheHolds),
  PICTURE_CACHE_ACCESS_KEY: withRule(optionalSecretFile({ minBytes: 3 }), pictureCacheHolds),
  PICTURE_CACHE_SECRET_KEY: withRule(optionalSecretFile({ minBytes: 8 }), pictureCacheHolds),
  /** The whole fetch of a source picture, redirects included, and the most bytes it may have. */
  PICTURE_SOURCE_TIMEOUT_MS: int({ min: 1_000, max: 30_000, default: 10_000 }),
  PICTURE_SOURCE_MAX_BYTES: int({ min: 100_000, max: 30_000_000, default: 10_000_000 }),
  /** Source pictures fetched at once; past it a request answers 503 at once. */
  PICTURE_PROXY_MAX_IN_FLIGHT: int({ min: 1, max: 64, default: 8 }),
  PROBE_PORT: int({ min: 1024, max: 65535, default: 8081 }),
});

/** Mutual TLS to the API's internal listener: the worker's client certificate, its key and the API's CA, or none in dev and test. */
const WORKER_TLS = ["API_TLS_CERT", "API_TLS_KEY", "API_CA"] as const;
const workerTlsHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = WORKER_TLS.filter((key) => config[key] !== undefined).length;
  const https = String(config.API_INTERNAL_URL).startsWith("https:");
  return (
    (set === WORKER_TLS.length && https) || (set === 0 && (config.UNSET_ENV === "dev" || config.UNSET_ENV === "test"))
  );
};
const workerTlsFile = () => withRule(optionalSecretFile({ minBytes: 64 }), workerTlsHolds);

/**
 * The plugin worker (src/plugin-worker.ts), run from this image as its own service. It holds no secret it shares with
 * the API (decision 9): its own signing key, whose public half the API holds, opens a 10-minute session token, and the
 * API raises events and runs plugins for it. Besides that it has its own client certificate to the API and the queue
 * Valkey it takes events from. No database role, OpenFGA key, package store key or runner address.
 */
export const pluginWorkerConfig = defineEntrypointConfig("plugin-worker", {
  /** The API's internal listener, https://api:8080 outside dev and test. */
  API_INTERNAL_URL: withRule(url({ protocols: ["https:", "http:"] }), workerTlsHolds),
  API_TLS_CERT: workerTlsFile(),
  API_TLS_KEY: workerTlsFile(),
  API_CA: workerTlsFile(),
  /** The worker's own Ed25519 private key, PKCS #8 PEM; the API's PLUGIN_WORKER_PUBLIC_KEY is its public half. */
  PLUGIN_WORKER_SIGNING_KEY: requiredEd25519KeyFile(),
  /** The queue Valkey (VALKEY_QUEUE_URL in the API's configuration) as the worker's own ACL user, its password and CA. */
  VALKEY_URL: url({ protocols: ["redis:", "rediss:"] }),
  VALKEY_USER: str({ pattern: VALKEY_USER, default: "default" }),
  VALKEY_PASSWORD: withRule(
    optionalSecretFile({ minBytes: 32 }),
    (config) => config.UNSET_ENV === "dev" || config.UNSET_ENV === "test" || config.VALKEY_PASSWORD !== undefined,
  ),
  VALKEY_TLS_CA: withRule(
    optionalSecretFile({ minBytes: 64 }),
    (config) => config.VALKEY_TLS_CA === undefined || String(config.VALKEY_URL).startsWith("rediss:"),
  ),
  VALKEY_TIMEOUT_MS: int({ min: 10, max: 5_000, default: 1_000 }),
  /** The image's health probe: plain HTTP on 127.0.0.1 inside the container (server-kit `probeAnswer`). */
  PROBE_PORT: int({ min: 1024, max: 65535, default: 8081 }),
});
