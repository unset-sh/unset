// The backend process's configuration: the keys every entrypoint has (UNSET_ENV, UNSET_SERVICE, UNSET_COMMIT,
// LISTEN_PORT) and those of each dependency it builds. A missing or invalid key refuses boot (exit 78). Secrets come
// only from `<KEY>_FILE` files, which the operator places.
import { ASKS_FOR_PLUGIN_SPACES } from "./libs/atproto/oauth/scopes.ts";
import { authSecretsFile } from "./libs/auth/secrets.ts";
import { ed25519KeyFile } from "./libs/chat-server/index.ts";
import { LOCAL_PLC_ORIGIN } from "./libs/egress/index.ts";
import { indexerPoolFields, poolFields, postgresFields, postgresFieldsAs } from "./libs/postgres/config.ts";
import { uploadsAllowed } from "./modules/image/upload.ts";
import { sealFields } from "@unset-sh/seal";
import {
  type Config,
  defineEntrypointConfig,
  type Field,
  int,
  isDevOrTest,
  list,
  oneOf,
  optionalSecretFile,
  optionalStr,
  optionalUrl,
  origin,
  type Secret,
  secretFile,
  str,
  url,
  valkeyUser,
  withRule,
} from "@unset-sh/server-kit";

/** https anywhere, or plain http to exactly the in-stack PLC directory (libs/egress `localPlc`). */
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
  isDevOrTest(config) || (config.INTERNAL_HOSTS as readonly string[]).length <= 1;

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
  return isDevOrTest(config) && LOOPBACK_ORIGIN.test(origin) && config.ATPROTO_OAUTH_KEYSET === undefined;
};

/**
 * The internal API's TLS (mutual TLS with its callers, staging included): backend's server certificate and key, and
 * the CA that signs its callers' client certificates; web and chat-door each present one. Each is a PEM file
 * named by `<KEY>_FILE`, made with unset-sh/deployment's scripts/internal-tls.sh. All three or none; none
 * only where UNSET_ENV is dev or test, which serve plain HTTP.
 */
const TLS_KEYS = ["INTERNAL_TLS_CERT", "INTERNAL_TLS_KEY", "INTERNAL_TLS_CLIENT_CA"] as const;
const tlsHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = TLS_KEYS.filter((key) => config[key] !== undefined).length;
  return set === TLS_KEYS.length || (set === 0 && isDevOrTest(config));
};
const tlsFields = {
  INTERNAL_TLS_CERT: withRule(optionalSecretFile({ minBytes: 64 }), tlsHolds),
  INTERNAL_TLS_KEY: withRule(optionalSecretFile({ minBytes: 64 }), tlsHolds),
  INTERNAL_TLS_CLIENT_CA: withRule(optionalSecretFile({ minBytes: 64 }), tlsHolds),
};

/**
 * Picture uploads (modules/image/upload.ts): the image worker's origin and the CA that signed its certificate, and
 * the Valkey that keeps drafts. All optional together: with none, uploads answer `uploads_off`. The worker is
 * https with its CA outside dev and test, and the API shows INTERNAL_TLS_CERT and _KEY as its client certificate.
 */
const uploadsHold = (config: Readonly<Record<string, unknown>>): boolean => {
  const dev = isDevOrTest(config);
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
   * The Valkey that keeps what a restart must not lose, the background jobs, apart from the
   * cache at VALKEY_URL (deploy/services/valkey). Same CA and scheme; its own ACL user (VALKEY_QUEUE_USER) and password
   * (VALKEY_QUEUE_PASSWORD), never in the URL. Only dev and test may leave it out: both then live at VALKEY_URL, and
   * without that no job runs.
   */
  VALKEY_QUEUE_URL: withRule(optionalUrl({ protocols: ["redis:", "rediss:"] }), (config) =>
    typeof config.VALKEY_QUEUE_URL === "string"
      ? typeof config.VALKEY_URL === "string" &&
        new URL(config.VALKEY_URL).protocol === new URL(config.VALKEY_QUEUE_URL).protocol
      : isDevOrTest(config),
  ),
  VALKEY_QUEUE_USER: valkeyUser(),
  VALKEY_QUEUE_PASSWORD: withRule(optionalSecretFile({ minBytes: 32 }), (config) =>
    config.VALKEY_QUEUE_URL === undefined
      ? config.VALKEY_QUEUE_PASSWORD === undefined
      : isDevOrTest(config) || config.VALKEY_QUEUE_PASSWORD !== undefined,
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
/**
 * The runner switches plugins on and needs the package store and the stored values, each with its key: without the
 * latter, removing a plugin could not delete what it kept. Without the runner both may stay: what plugins stored is
 * still exported and erased.
 */
const pluginsHold = (config: Readonly<Record<string, unknown>>): boolean => {
  const store = [config.PLUGIN_STORE_ACCESS_KEY, config.PLUGIN_STORE_SECRET_KEY];
  const values = [config.PLUGIN_DATA_ACCESS_KEY, config.PLUGIN_DATA_SECRET_KEY];
  const has = (keys: readonly unknown[]) => keys.every((key) => key !== undefined);
  const none = (keys: readonly unknown[]) => keys.every((key) => key === undefined);
  if (![store, values].every((keys) => has(keys) || none(keys))) return false;
  if (config.PLUGIN_STORE_URL === undefined && (has(store) || has(values))) return false;
  return config.PLUGIN_RUNNER_URL === undefined || (has(store) && has(values));
};
const pluginValuesHold = (config: Readonly<Record<string, unknown>>): boolean =>
  config.PLUGIN_VALUES !== "space" || (ASKS_FOR_PLUGIN_SPACES && config.VALKEY_URL !== undefined);
/** A raw Ed25519 public key, base64url: 32 bytes are 43 characters. */
const rawPublicKey = optionalStr({ pattern: /[A-Za-z0-9_-]{43}/ });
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
    optionalStr({ pattern: /skip/ }),
    (config) => config.PICTURE_CHECK === undefined || config.OZONE_URL === undefined,
  ),
};

/** The classifier and the labels that flag: both or neither. */
const classifierHolds = (config: Readonly<Record<string, unknown>>): boolean =>
  (config.TEXT_CLASSIFIER_URL === undefined) === ((config.TEXT_CLASSIFIER_LABELS as readonly string[]).length === 0);
const LABEL = str({ pattern: /[A-Za-z0-9_/ -]{1,64}/ });
const textSafetyFields = {
  /**
   * The known-abuse address and term list file the operator places (shared/text-safety/lists.ts). Unset, no address
   * is refused and no term flagged; a file that does not load refuses the start.
   */
  TEXT_SAFETY_LISTS: optionalStr({ pattern: /\/[^\0]{1,4095}/ }),
  /** The self-hosted text classifier (Text Embeddings Inference) inside the stack. Unset, text is not classified. */
  TEXT_CLASSIFIER_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), classifierHolds),
  /** The score, in percent, at which a label sends the text to review. */
  TEXT_CLASSIFIER_THRESHOLD: int({ min: 50, max: 100, default: 80 }),
  /** The model's labels that send text to review, such as `toxic`. Required with the classifier. */
  TEXT_CLASSIFIER_LABELS: withRule(list(LABEL, { default: [] }), classifierHolds),
  /** The model's labels for sexual content involving minors, which flag and report as child safety. */
  TEXT_CLASSIFIER_CHILD_LABELS: list(LABEL, { default: [] }),
};

/** Whether members here are real people: what starts only with every safeguard in place goes by this. */
export const membersAreReal = (config: { readonly WEB_ORIGIN: string; readonly PICTURE_CHECK?: string | undefined }) =>
  !uploadsAllowed(config.WEB_ORIGIN, config.PICTURE_CHECK === "skip");
/**
 * The known-abuse screen's hash list and the key its evidence packages are sealed to: both or neither, and neither only
 * where every account is a test account.
 */
const screenHolds = (config: Readonly<Record<string, unknown>>): boolean =>
  (config.PICTURE_HASH_LIST === undefined) === (config.EVIDENCE_PUBLIC_KEY === undefined) &&
  (config.PICTURE_HASH_LIST !== undefined || !membersAreReal(config as { WEB_ORIGIN: string; PICTURE_CHECK?: string }));
const screenFields = {
  /**
   * The PDQ hash list every new picture is matched against (modules/image/safety.ts): one hash per line, optionally
   * followed by the list's name. Read at start; a damaged file stops the API. Unset, or without a hash in it, the API starts
   * only where every account is a test account.
   */
  PICTURE_HASH_LIST: withRule(optionalStr({ pattern: /\/[A-Za-z0-9._/-]+/ }), screenHolds),
  /**
   * The raw X25519 public key, base64url, that evidence packages are sealed to (modules/image/evidence.ts). Its private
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
   * made at (libs/auth/chat-unlock.ts). Unset, chat unlocks only with its own chat passkeys.
   */
  CHAT_ORIGIN: optionalUrl({ protocols: ["https:", "http:"] }),
  /** The door's internal count port; unset, the count is null. */
  CHAT_DOOR_COUNT_URL: optionalUrl({ protocols: ["http:", "https:"] }),
  /**
   * RustFS holding Synapse's synapse-media bucket (http://rustfs:9000), and the API's `synapse-media-deleter` key to it,
   * which only deletes (deploy/services/matrix/media-deleter-policy.json). Unset, a member's files cannot be deleted,
   * so deleting a message with a file, "Delete my message history" and erasing a member with chat answer unavailable.
   */
  CHAT_MEDIA_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), chatMediaHolds),
  CHAT_MEDIA_ACCESS_KEY: withRule(optionalSecretFile({ minBytes: 3 }), chatMediaHolds),
  CHAT_MEDIA_SECRET_KEY: withRule(optionalSecretFile({ minBytes: 8 }), chatMediaHolds),
};

/** Tap's admin password. Tap's entrypoint (deploy/services/atproto) accepts the same files. */
const tapPassword = (config: Readonly<Record<string, unknown>>): boolean =>
  /^[0-9A-Fa-f]{64}$/.test((config.TAP_ADMIN_PASSWORD as Secret).reveal());

/** Reading Tap's channel in the API: its address and password together or neither, and never without a login to write. */
const tapHolds = (config: Readonly<Record<string, unknown>>): boolean =>
  (config.TAP_URL === undefined) === (config.TAP_ADMIN_PASSWORD === undefined) &&
  (config.TAP_URL === undefined || config.PG_INDEXER_PASSWORD !== undefined);

/**
 * The index of public records in the API (libs/tap/public-index.ts). With PG_INDEXER_PASSWORD alone it compares the index
 * with members' PDSes, whoever reads Tap's channel. With all three it reads the channel too, in place of the process
 * src/indexer.ts, which need not run then.
 */
const publicIndexFields = {
  TAP_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), tapHolds),
  TAP_ADMIN_PASSWORD: withRule(
    { ...optionalSecretFile({ minBytes: 64 }), allowed: "64 hexadecimal characters" },
    (config) => tapHolds(config) && (config.TAP_ADMIN_PASSWORD === undefined || tapPassword(config)),
  ),
  PG_INDEXER_USER: str({ pattern: /[a-z_][a-z0-9_]{0,62}/, default: "indexer" }),
  PG_INDEXER_PASSWORD: withRule(optionalSecretFile({ minBytes: 16 }), tapHolds),
};

export const backendConfig = defineEntrypointConfig("backend", {
  ...postgresFields,
  ...poolFields,
  // Better Auth's own pool, as `backend_auth` (migration 0002), on the same server and database.
  PG_AUTH_USER: str({ pattern: /[a-z_][a-z0-9_]{0,62}/, default: "backend_auth" }),
  PG_AUTH_PASSWORD: secretFile({ minBytes: 16 }),
  PG_AUTH_POOL_MAX: int({ min: 1, max: 20, default: 5 }),
  /** The leases' own pool (work-lease.ts), in short queries, so asking for one never waits behind other queries. */
  LOCK_POOL_MAX: int({ min: 1, max: 20, default: 3 }),
  ...publicIndexFields,
  ...sealFields,
  /**
   * Better Auth's versioned secrets, current first (libs/auth/secrets.ts): the current signs session tokens and
   * encrypts, the rest still decrypt. A new current version signs every member out.
   */
  BETTER_AUTH_SECRETS: withRule(authSecretsFile(), authSecretHolds),
  /** The single secret from before BETTER_AUTH_SECRETS; beside it, only opens data encrypted before versioning. */
  BETTER_AUTH_SECRET: withRule(optionalSecretFile({ minBytes: 32 }), authSecretHolds),
  WEB_ORIGIN: withRule(origin({ protocols: ["http:", "https:"] }), oauthHolds),
  /** Private ES256 JWKS, placed by the operator; only API reads it. The adapter validates every key before serving. */
  ATPROTO_OAUTH_KEYSET: withRule(optionalSecretFile({ minBytes: 64 }), oauthHolds),
  /**
   * unset's own #atproto key, secp256k1 as 64 hex characters (libs/atproto/service-identity.ts): the key of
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
   * prompt_values_supported). Unset leaves sign-up closed without it. Every other server gets one place at a time
   * where changes wait on members' servers (docs/decisions/0026).
   */
  SIGN_UP_SERVER: optionalUrl({ protocols: ["https:"] }),
  GROUP_HOST_URL: withRule(
    optionalUrl({ protocols: ["https:"] }),
    (config) => config.GROUP_HOST_URL === undefined || config.SERVICE_SIGNING_KEY !== undefined,
  ),
  PLC_URL: plcUrl,
  /**
   * Hostnames the egress guard lets resolve to private addresses: a PDS and PLC directory inside a dev stack
   * (deploy/services/atproto). Anywhere else, at most one: our own PDS, reached inside the stack rather than out and back
   * through the public edge.
   */
  INTERNAL_HOSTS: withRule(list(str({ pattern: HOSTNAME }), { default: [] }), internalHostsHold),
  /**
   * The public host names of the PDSes whose changes Tap hears: those on the relay it reads (TAP_RELAY_URL). Only their
   * accounts are shown from the index of public records; every other account is read from its own PDS at each visit, as
   * all are when this is empty.
   */
  INDEXED_SERVERS: list(str({ pattern: HOSTNAME }), { default: [] }),
  IDENTITY_HTTP_TIMEOUT_MS: int({ min: 100, max: 30_000, default: 5_000 }),
  IDENTITY_DNS_TIMEOUT_MS: int({ min: 100, max: 30_000, default: 3_000 }),
  /**
   * How long a DID document or a handle's DID is used without asking again (libs/atproto/identity.ts). Under the ten
   * minutes the OAuth spec recommends for sign-in flows, which use it too (atproto.com/specs/oauth).
   */
  IDENTITY_CACHE_TTL_S: int({ min: 1, max: 599, default: 300 }),
  /** The same for a refusal: a handle or DID that does not exist, or a handle its account does not name. */
  IDENTITY_ABSENT_TTL_S: int({ min: 1, max: 599, default: 60 }),
  /** Accounts kept in memory, for members and for everyone else each. */
  IDENTITY_CACHE_MAX: int({ min: 1, max: 100_000, default: 10_000 }),
  ...tlsFields,
  ...uploadFields,
  ...chatFields,
  ...ozoneFields,
  ...textSafetyFields,
  ...screenFields,
  /**
   * Where confirmation codes are mailed from: an SMTP URL in a file (it holds the provider's key;
   * libs/mail) and the From address. Both or neither; unset, email codes answer `mail_unavailable`. In dev and
   * test the URL may be a catcher with no login or TLS, such as Mailpit (`smtp://mailpit:1025`).
   */
  MAIL_SMTP_URL: withRule(optionalSecretFile({ minBytes: 8 }), mailHolds),
  MAIL_FROM: withRule(optionalStr({ pattern: MAIL_FROM }), mailHolds),
  /**
   * The plugin runner (apps/plugin-runner), the package store (RustFS bucket plugin-packages) with the API's read-only
   * key, and the packages Core offers, each by the SHA-256 of its index. The runner needs the store and the key below. To
   * switch plugins off, unset PLUGIN_RUNNER_URL alone: without the keys, the account of a member with a plugin can be
   * neither exported nor fully erased.
   */
  PLUGIN_RUNNER_URL: withRule(optionalUrl({ protocols: ["http:"] }), pluginsHold),
  PLUGIN_STORE_URL: withRule(optionalUrl({ protocols: ["http:", "https:"] }), pluginsHold),
  PLUGIN_STORE_ACCESS_KEY: withRule(optionalSecretFile({ minBytes: 3 }), pluginsHold),
  PLUGIN_STORE_SECRET_KEY: withRule(optionalSecretFile({ minBytes: 8 }), pluginsHold),
  /**
   * The API's key to plugins' stored values (RustFS bucket plugin-data, deploy/services/rustfs/plugin-data), at
   * PLUGIN_STORE_URL. Both or neither. They stay set while plugins are switched off.
   */
  PLUGIN_DATA_ACCESS_KEY: withRule(optionalSecretFile({ minBytes: 3 }), pluginsHold),
  PLUGIN_DATA_SECRET_KEY: withRule(optionalSecretFile({ minBytes: 8 }), pluginsHold),
  /**
   * Where the plugins Core offers come from: `store` reads PLUGIN_PACKAGES from the package store; `bundle` reads the
   * approved packages in the image (packages/plugins/approved.json), each only while the database holds its id as the
   * approved one, and PLUGIN_PACKAGES is not used. `store` goes with the package store, once the plugin release passed.
   */
  PLUGIN_SOURCE: oneOf(["store", "bundle"], { default: "store" }),
  /**
   * Where what plugins store is kept: `bucket` is unset's own store (PLUGIN_DATA_*), `space` the member's own data
   * server. `space` needs Valkey, which counts the writes, and sign-in asking for the plugin spaces, as it does
   * (libs/atproto/oauth/scopes.ts).
   */
  PLUGIN_VALUES: withRule(oneOf(["bucket", "space"], { default: "bucket" }), pluginValuesHold),
  PLUGIN_PACKAGES: list(str({ pattern: /^[0-9a-f]{64}$/ }), { default: [] }),
  SPACE_NOTIFY_KEY: optionalSecretFile({ minBytes: 32 }),
  /** Our SearXNG (deploy/services/searxng), inside the stack. Unset, web search answers `search_unavailable`. */
  SEARXNG_URL: optionalUrl({ protocols: ["http:", "https:"] }),
  /**
   * Unset's own accounts, by DID: they carry the official badge and may use the reserved names
   * (shared/identity/reserved-names.ts). Empty, no account is official.
   */
  OFFICIAL_ACCOUNTS: list(str({ pattern: /^did:(?:plc:[a-z2-7]{24}|web:[a-z0-9.-]+)$/ }), { default: [] }),
  /**
   * The moderation service members' reports go to (Ozone's DID, the local OZONE_SERVER_DID). Unset, reporting answers
   * `reports_unavailable`.
   */
  MODERATION_SERVICE_DID: optionalStr({ pattern: /^did:(?:plc:[a-z2-7]{24}|web:[a-z0-9.-]+)$/ }),
  /** The image's health probe: plain HTTP on 127.0.0.1 inside the container (server-kit `probeAnswer`). */
  PROBE_PORT: int({ min: 1024, max: 65535, default: 8081 }),
  /** 0.0.0.0 lets other machines ask it, which only the cluster needs, where a network rule names the one that may. */
  PROBE_HOST: oneOf(["127.0.0.1", "0.0.0.0"], { default: "127.0.0.1" }),
});

/** @public */
export type BackendConfig = Config<typeof backendConfig.fields>;

/**
 * The indexer (src/indexer.ts), run from this image as its own service: Tap's channel in, the AppView index out, as
 * Postgres role `indexer`. The database and Tap passwords come only from `<KEY>_FILE`.
 */
export const indexerConfig = defineEntrypointConfig("indexer", {
  /** Tap's HTTP and WebSocket base, http://tap:2480 on the internal network. */
  TAP_URL: url({ protocols: ["http:", "https:"] }),
  TAP_ADMIN_PASSWORD: withRule({ ...secretFile({ minBytes: 64 }), allowed: "64 hexadecimal characters" }, tapPassword),
  /** Both as the API has them, for `membersAreReal` alone. */
  WEB_ORIGIN: origin({ protocols: ["http:", "https:"] }),
  PICTURE_CHECK: optionalStr({ pattern: /skip/ }),
  ...postgresFieldsAs("indexer"),
  ...indexerPoolFields,
  /** The image's health probe: plain HTTP on 127.0.0.1 inside the container (server-kit `probeAnswer`). */
  PROBE_PORT: int({ min: 1024, max: 65535, default: 8081 }),
  /** 0.0.0.0 lets other machines ask it, which only the cluster needs, where a network rule names the one that may. */
  PROBE_HOST: oneOf(["127.0.0.1", "0.0.0.0"], { default: "127.0.0.1" }),
});
