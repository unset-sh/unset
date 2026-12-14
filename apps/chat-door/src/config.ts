// The chat door's configuration, read once at boot; secrets come only from `<KEY>_FILE`.
import { MAX_KEYS_PER_ROLE } from "@unset-sh/chat-envelope";
import { sealFields } from "@unset-sh/seal";
import {
  defineEntrypointConfig,
  int,
  list,
  optionalSecretFile,
  origin,
  poolFields,
  postgresFields,
  secretFile,
  str,
  url,
  withRule,
} from "@unset-sh/server-kit";

const dev = (config: Readonly<Record<string, unknown>>) => config.UNSET_ENV === "dev" || config.UNSET_ENV === "test";

/** Mutual TLS to the API: the client certificate, its key and the API's CA, or none in dev and test. */
const TLS_KEYS = ["INTERNAL_TLS_CERT", "INTERNAL_TLS_KEY", "API_CA"] as const;
const tlsHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = TLS_KEYS.filter((key) => config[key] !== undefined).length;
  const https = String(config.API_URL).startsWith("https:");
  return (set === TLS_KEYS.length && https) || (set === 0 && dev(config));
};
const tlsFile = () => withRule(optionalSecretFile({ minBytes: 64 }), tlsHolds);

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
  /**
   * The API's raw Ed25519 ticket public key, base64url (the half of its CHAT_TICKET_SIGNING_KEY), role `api`; two,
   * comma-separated, while the API's ticket key is replaced.
   */
  CHAT_TICKET_PUBLIC_KEY: withRule(list(str({ pattern: /[A-Za-z0-9_-]{43}/ })), (config) => {
    const keys = config.CHAT_TICKET_PUBLIC_KEY;
    return Array.isArray(keys) && keys.length <= MAX_KEYS_PER_ROLE;
  }),
  /** The door's Ed25519 private key, PKCS #8 PEM: the API's CHAT_DOOR_PUBLIC_KEY and Synapse's chat_door_public_key
   * are its public half. */
  DOOR_SIGNING_KEY: secretFile({ minBytes: 64 }),
  /** Synapse's client listener, http://synapse:8008 on network `chat`, where the door signs browsers in. */
  CHAT_SERVER_URL: url({ protocols: ["https:", "http:"] }),
  API_URL: url({ protocols: ["https:", "http:"] }),
  INTERNAL_TLS_CERT: tlsFile(),
  INTERNAL_TLS_KEY: tlsFile(),
  API_CA: tlsFile(),
  ...postgresFields({ user: "door" }),
  ...poolFields({ max: 10, default: 5 }),
  ...sealFields,
});
