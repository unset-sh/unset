// The indexer's configuration, read once at boot through server-kit: a missing or invalid key refuses to start, naming
// the key, never its value. The database password and Tap's admin password come only from `<KEY>_FILE`.
import {
  defineEntrypointConfig,
  int,
  oneOf,
  optionalSecretFile,
  secretFile,
  str,
  url,
  withRule,
} from "@unset-sh/server-kit";

/** A Compose service name or loopback, where plain TCP to Postgres is allowed; anything else needs verify-full. */
const PLAIN_PG_HOST = /^([a-z][a-z0-9-]{0,62}|127\.0\.0\.1|::1)$/;

export const configSchema = defineEntrypointConfig("indexer", {
  /** Tap's HTTP and WebSocket base, http://tap:2480 on the internal network. */
  TAP_URL: url({ protocols: ["http:", "https:"] }),
  /** Tap's admin password (TAP_ADMIN_PASSWORD there), sent as basic auth; none only when Tap has none. */
  TAP_ADMIN_PASSWORD: optionalSecretFile({ minBytes: 16 }),
  // shortcut: the indexer reads its own Postgres keys as the chat door does, rather than apps/api's
  // adapters/postgres/config.ts, which needs the API's egress classifier; move both into packages/db with that classifier.
  PG_HOST: str({ pattern: /[a-z0-9.:-]{1,253}/ }),
  PG_PORT: int({ min: 1, max: 65535, default: 5432 }),
  PG_DATABASE: str({ pattern: /[a-z_][a-z0-9_]{0,62}/ }),
  PG_USER: str({ pattern: /[a-z_][a-z0-9_]{0,62}/, default: "indexer" }),
  PG_PASSWORD: secretFile({ minBytes: 16 }),
  PG_SSLMODE: withRule(
    oneOf(["disable", "verify-full"]),
    (config) => config.PG_SSLMODE !== "disable" || PLAIN_PG_HOST.test(String(config.PG_HOST)),
  ),
  PG_POOL_MAX: int({ min: 1, max: 10, default: 2 }),
});
