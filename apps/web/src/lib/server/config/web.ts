// The web process's settings: each field is one environment variable that src/env.ts declares to SvelteKit, and the
// rules across fields run once SvelteKit has read them (runtime.ts). A step adds the fields its routes need.
import { isIP } from "node:net";
import {
  checkRules,
  type Config,
  defineEntrypointConfig,
  type Field,
  hstsFields,
  int,
  isDevOrTest,
  oneOf,
  optionalSecretFile,
  optionalUrl,
  origin,
  type Rule,
  str,
  valkeyUser,
  withRule,
} from "@unset-sh/server-kit";
import { httpKitConfig } from "../http/index.ts";
import { fieldValues } from "./env-vars.ts";

/** Search and AI listing for the whole site. Off by default, so every response says noindex. */
const searchConfig = {
  SEARCH_LISTING: oneOf(["on", "off"], { default: "off" }),
};

/** Where the legal pages send privacy requests and support questions: an email address or an https link. Unset, the pages say "not published yet". */
const contact: Field<string | undefined> = {
  ...str({ pattern: /[^\s@<>()[\]]+@[a-z0-9.-]+\.[a-z]{2,}|https:\/\/[^\s<>()[\]]+/ }),
  optional: true,
};
const legalConfig = { PRIVACY_CONTACT: contact, SUPPORT_CONTACT: contact };

/**
 * Backend's internal API, called by web's server only. Outside dev and test it is https with mutual TLS: web shows its
 * client certificate and trusts only the configured CA. Each certificate and key is a PEM file named by `<KEY>_FILE`;
 * an https origin takes all three and plain http none (apps/web/docs/site/running.md).
 */
const TLS_KEYS = ["BACKEND_TLS_CERT", "BACKEND_TLS_KEY", "BACKEND_TLS_CA"] as const;
const backendHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = TLS_KEYS.filter((key) => config[key] !== undefined).length;
  if (String(config.BACKEND_URL).startsWith("https:")) return set === TLS_KEYS.length;
  return set === 0 && isDevOrTest(config);
};
const backendConfig = {
  BACKEND_URL: withRule(origin({ protocols: ["http:", "https:"] }), backendHolds),
  BACKEND_TLS_CERT: withRule(optionalSecretFile({ minBytes: 64 }), backendHolds),
  BACKEND_TLS_KEY: withRule(optionalSecretFile({ minBytes: 64 }), backendHolds),
  BACKEND_TLS_CA: withRule(optionalSecretFile({ minBytes: 64 }), backendHolds),
  /** How long the gate reuses backend's answer for a session before asking again; 0 asks on every request. */
  SESSION_FRESH_MS: int({ min: 0, max: 10_000, default: 10_000 }),
};

/**
 * The store every copy of web shares its per-address and per-member rate limits through. Unset, each process limits from
 * its own memory. Set, it needs the password of VALKEY_USER (an ACL user on the queue Valkey, or `default`) and the key
 * the copies derive bucket names from (32 random bytes or more), and outside dev and test it is `rediss:`, verified
 * against VALKEY_TLS_CA when given.
 */
const VALKEY_SECRETS = ["VALKEY_PASSWORD", "RATE_LIMIT_KEY"] as const;
const valkeyHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const url = config.VALKEY_URL;
  if (url === undefined)
    return VALKEY_SECRETS.every((key) => config[key] === undefined) && config.VALKEY_TLS_CA === undefined;
  const tls = typeof url === "string" && url.startsWith("rediss:");
  const relaxed = isDevOrTest(config);
  return VALKEY_SECRETS.every((key) => config[key] !== undefined) && (tls || relaxed) && (tls || !config.VALKEY_TLS_CA);
};
const sharedLimitConfig = {
  VALKEY_URL: withRule(optionalUrl({ protocols: ["redis:", "rediss:"] }), valkeyHolds),
  VALKEY_USER: valkeyUser(),
  VALKEY_PASSWORD: withRule(optionalSecretFile({ minBytes: 32 }), valkeyHolds),
  VALKEY_TLS_CA: withRule(optionalSecretFile({ minBytes: 64 }), valkeyHolds),
  RATE_LIMIT_KEY: withRule(optionalSecretFile({ minBytes: 32 }), valkeyHolds),
  /** How long the gate waits for the store before it limits from process memory instead. */
  VALKEY_TIMEOUT_MS: int({ min: 10, max: 2_000, default: 250 }),
};

/**
 * Chat on unset.cc (apps/chat-door's PUBLIC_ORIGIN). Unset, Messages stays "coming soon" and no frame is allowed. Set,
 * the shell links and frames it; https outside dev and test, and never web's own origin, since the dock's frame is
 * allowed scripts and same-origin.
 */
const chatOrigin: Field<string | undefined> = { ...origin({ protocols: ["https:", "http:"] }), optional: true };
const chatSecure = (config: Readonly<Record<string, unknown>>): boolean =>
  String(config.CHAT_ORIGIN).startsWith("https:") || isDevOrTest(config);
const chatConfig = {
  CHAT_ORIGIN: withRule(chatOrigin, (config) => config.CHAT_ORIGIN === undefined || chatSecure(config)),
};
const chatApart: Rule<{ CHAT_ORIGIN: Field<string | undefined>; PUBLIC_ORIGIN: Field<string> }> = {
  key: "CHAT_ORIGIN",
  reason: "same_origin",
  holds: (config) =>
    config.CHAT_ORIGIN === undefined ||
    !URL.canParse(config.PUBLIC_ORIGIN) ||
    new URL(config.CHAT_ORIGIN).origin !== new URL(config.PUBLIC_ORIGIN).origin,
};

export const schema = defineEntrypointConfig(
  "web",
  {
    // Host processes stay on loopback unless deployment explicitly chooses another interface. A literal address
    // avoids DNS changing the interface at boot; IPv6 zone identifiers are not deployment settings here.
    LISTEN_HOST: withRule(str({ default: "127.0.0.1" }), (config) => {
      const host = String(config.LISTEN_HOST);
      return isIP(host) !== 0 && !host.includes("%");
    }),
    ...httpKitConfig,
    ...searchConfig,
    ...hstsFields,
    ...legalConfig,
    ...backendConfig,
    ...sharedLimitConfig,
    ...chatConfig,
  },
  { rules: [chatApart] },
);

export type WebConfig = Config<(typeof schema)["fields"]>;

/** The settings from the variables SvelteKit read and checked one by one; a broken rule across them is a ConfigError. */
export const webConfig = (values: Readonly<Record<string, unknown>>): WebConfig =>
  checkRules(schema, fieldValues(schema.fields, values));
