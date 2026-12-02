// The chat door's configuration, read once at boot through server-kit: a missing or invalid key refuses to start (exit
// 78) naming the key, never its value. Secrets (the database password, the seal keyring, the signing key and the TLS
// files) come only from `<KEY>_FILE`.
import { sealFields } from "@unset-sh/seal";
import {
  defineEntrypointConfig,
  int,
  oneOf,
  optionalSecretFile,
  origin,
  secretFile,
  str,
  url,
  withRule,
} from "@unset-sh/server-kit";

const dev = (config: Readonly<Record<string, unknown>>) => config.UNSET_ENV === "dev" || config.UNSET_ENV === "test";

/** Mutual TLS to chat-admin and the API: the client certificate, its key and both CAs, or none in dev and test. */
const TLS_KEYS = ["INTERNAL_TLS_CERT", "INTERNAL_TLS_KEY", "CHAT_ADMIN_CA", "API_CA"] as const;
const tlsHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = TLS_KEYS.filter((key) => config[key] !== undefined).length;
  const https = String(config.CHAT_ADMIN_URL).startsWith("https:") && String(config.API_URL).startsWith("https:");
  return (set === TLS_KEYS.length && https) || (set === 0 && dev(config));
};
const tlsFile = () => withRule(optionalSecretFile({ minBytes: 64 }), tlsHolds);

/** A Compose service name or loopback, where plain TCP to Postgres is allowed; anything else needs verify-full. */
const PLAIN_PG_HOST = /^([a-z][a-z0-9-]{0,62}|127\.0\.0\.1|::1)$/;

export const configSchema = defineEntrypointConfig("chat-door", {
  /** The door's own origin (https://unset.cc), for the page's CSP and the POST origin check. */
  PUBLIC_ORIGIN: origin({ protocols: ["https:", "http:"] }),
  /** unset.sh, where the hop signs its ticket and the one site that may frame the box. */
  WEB_ORIGIN: origin({ protocols: ["https:", "http:"] }),
  /** The homeserver's server_name: unset.cc, or local.unset.cc locally. */
  CHAT_SERVER_NAME: str({ pattern: /[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?/ }),
  /** The count listener's address: 10.250.38.19 on network `chat`, the one address Synapse's pusher may reach. */
  COUNT_HOST: str({ pattern: /[0-9.]{7,15}/, default: "127.0.0.1" }),
  COUNT_PORT: int({ min: 1024, max: 65535, default: 8090 }),
  PROBE_PORT: int({ min: 1024, max: 65535, default: 8092 }),
  /** The built chat page (apps/chat); without one, production refuses to start and dev and test show a placeholder. */
  CHAT_PAGE_DIR: str({ pattern: /\/\S+/, default: "/app/apps/chat/dist" }),
  /** The API's raw Ed25519 ticket public key, base64url (the half of its CHAT_TICKET_SIGNING_KEY), as kid `api`. */
  CHAT_TICKET_PUBLIC_KEY: str({ pattern: /[A-Za-z0-9_-]{43}/ }),
  /** The door's Ed25519 private key, PKCS #8 PEM: chat-admin's CHAT_ADMIN_DOOR_KEY and the API's CHAT_DOOR_PUBLIC_KEY
   * are its public half. */
  DOOR_SIGNING_KEY: secretFile({ minBytes: 64 }),
  CHAT_ADMIN_URL: url({ protocols: ["https:", "http:"] }),
  API_URL: url({ protocols: ["https:", "http:"] }),
  INTERNAL_TLS_CERT: tlsFile(),
  INTERNAL_TLS_KEY: tlsFile(),
  CHAT_ADMIN_CA: tlsFile(),
  API_CA: tlsFile(),
  // shortcut: the door reads its own four Postgres keys rather than apps/api's adapters/postgres/config.ts; move that
  // file to packages/db when a third app connects.
  PG_HOST: str({ pattern: /[a-z0-9.:-]{1,253}/ }),
  PG_PORT: int({ min: 1, max: 65535, default: 5432 }),
  PG_DATABASE: str({ pattern: /[a-z_][a-z0-9_]{0,62}/ }),
  PG_USER: str({ pattern: /[a-z_][a-z0-9_]{0,62}/, default: "door" }),
  PG_PASSWORD: secretFile({ minBytes: 16 }),
  PG_SSLMODE: withRule(
    oneOf(["disable", "verify-full"]),
    (config) => config.PG_SSLMODE !== "disable" || PLAIN_PG_HOST.test(String(config.PG_HOST)),
  ),
  PG_POOL_MAX: int({ min: 1, max: 10, default: 5 }),
  ...sealFields,
});
