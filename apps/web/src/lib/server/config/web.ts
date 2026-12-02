// The web process's settings: the shared config loader, so the cross-field rules and
// exit 78 hold here too. server.ts loads them with bootOrExit before it imports SvelteKit's handler and shares them
// through the process note (note.ts). A step adds the fields its routes need.
import { isIP } from "node:net";
import {
  type Config,
  type Field,
  defineEntrypointConfig,
  int,
  oneOf,
  optionalSecretFile,
  optionalUrl,
  origin,
  str,
  withRule,
} from "@unset-sh/server-kit";
import { httpKitConfig } from "../http/index.ts";

/**
 * Search and AI listing for the whole site. Off, the default, so a stack that leaves it unset is never
 * listed: every response says noindex.
 */
const searchConfig = {
  SEARCH_LISTING: oneOf(["on", "off"], { default: "off" }),
};

/**
 * Where the legal pages (lib/legal) send privacy requests and support questions: an email address or an https link.
 * Unset, the pages say "not published yet", so a stack without them still starts.
 */
const contact: Field<string | undefined> = {
  ...str({ pattern: /[^\s@<>()[\]]+@[a-z0-9.-]+\.[a-z]{2,}|https:\/\/[^\s<>()[\]]+/ }),
  optional: true,
};
const legalConfig = { PRIVACY_CONTACT: contact, SUPPORT_CONTACT: contact };

/**
 * Backend's internal API: web's server calls it, the browser never does. Outside dev and test it is
 * https with mutual TLS (staging included): web shows its configured client certificate and trusts
 * only the configured CA. Deployment ownership and the external legacy TLS helper are documented in
 * apps/web/docs/site/running.md. Each certificate/key is a PEM file named by `<KEY>_FILE`. An https origin takes
 * all three; plain http takes none, and only in dev and test.
 */
const TLS_KEYS = ["BACKEND_TLS_CERT", "BACKEND_TLS_KEY", "BACKEND_TLS_CA"] as const;
const backendHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = TLS_KEYS.filter((key) => config[key] !== undefined).length;
  if (String(config.BACKEND_URL).startsWith("https:")) return set === TLS_KEYS.length;
  return set === 0 && (config.UNSET_ENV === "dev" || config.UNSET_ENV === "test");
};
const backendConfig = {
  BACKEND_URL: withRule(origin({ protocols: ["http:", "https:"] }), backendHolds),
  BACKEND_TLS_CERT: withRule(optionalSecretFile({ minBytes: 64 }), backendHolds),
  BACKEND_TLS_KEY: withRule(optionalSecretFile({ minBytes: 64 }), backendHolds),
  BACKEND_TLS_CA: withRule(optionalSecretFile({ minBytes: 64 }), backendHolds),
};

/**
 * The store every copy of web shares its per-address and per-member rate limits through (http/limits/shared-limit.ts).
 * Unset, each process limits from its own memory, which is right for one copy. Set, it needs the
 * server's password and the key every copy derives its bucket names from (32 random bytes or more, the same file
 * for every copy), and outside dev and test it is `rediss:`: TLS, verified against VALKEY_TLS_CA when given.
 */
const VALKEY_SECRETS = ["VALKEY_PASSWORD", "RATE_LIMIT_KEY"] as const;
const valkeyHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const url = config.VALKEY_URL;
  if (url === undefined)
    return VALKEY_SECRETS.every((key) => config[key] === undefined) && config.VALKEY_TLS_CA === undefined;
  const tls = String(url).startsWith("rediss:");
  const relaxed = config.UNSET_ENV === "dev" || config.UNSET_ENV === "test";
  return VALKEY_SECRETS.every((key) => config[key] !== undefined) && (tls || relaxed) && (tls || !config.VALKEY_TLS_CA);
};
const sharedLimitConfig = {
  VALKEY_URL: withRule(optionalUrl({ protocols: ["redis:", "rediss:"] }), valkeyHolds),
  VALKEY_PASSWORD: withRule(optionalSecretFile({ minBytes: 32 }), valkeyHolds),
  VALKEY_TLS_CA: withRule(optionalSecretFile({ minBytes: 64 }), valkeyHolds),
  RATE_LIMIT_KEY: withRule(optionalSecretFile({ minBytes: 32 }), valkeyHolds),
  /** How long the gate waits for the store before it limits from process memory instead. */
  VALKEY_TIMEOUT_MS: int({ min: 10, max: 2_000, default: 250 }),
};

/**
 * Chat on unset.cc (apps/chat-door's PUBLIC_ORIGIN). Unset, Messages stays "coming soon" and no frame is allowed. Set,
 * the shell links and frames it and /chat/sign-in sends the ticket there; https outside dev and test.
 */
const chatOrigin: Field<string | undefined> = { ...origin({ protocols: ["https:", "http:"] }), optional: true };
const chatConfig = {
  CHAT_ORIGIN: withRule(
    chatOrigin,
    (config) =>
      config.CHAT_ORIGIN === undefined ||
      String(config.CHAT_ORIGIN).startsWith("https:") ||
      config.UNSET_ENV === "dev" ||
      config.UNSET_ENV === "test",
  ),
};

export const schema = defineEntrypointConfig("web", {
  // Host processes stay on loopback unless deployment explicitly chooses another interface. A literal address
  // avoids DNS changing the interface at boot; IPv6 zone identifiers are not deployment settings here.
  LISTEN_HOST: withRule(str({ default: "127.0.0.1" }), (config) => {
    const host = String(config.LISTEN_HOST);
    return isIP(host) !== 0 && !host.includes("%");
  }),
  ...httpKitConfig,
  ...searchConfig,
  ...legalConfig,
  ...backendConfig,
  ...sharedLimitConfig,
  ...chatConfig,
});

export type WebConfig = Config<(typeof schema)["fields"]>;
