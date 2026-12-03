// The indexer's configuration, read once at boot through server-kit: a missing or invalid key refuses to start, naming
// the key, never its value. The database password and Tap's admin password come only from `<KEY>_FILE`.
import { defineEntrypointConfig, optionalSecretFile, poolFields, postgresFields, url } from "@unset-sh/server-kit";

export const configSchema = defineEntrypointConfig("indexer", {
  /** Tap's HTTP and WebSocket base, http://tap:2480 on the internal network. */
  TAP_URL: url({ protocols: ["http:", "https:"] }),
  /** Tap's admin password (TAP_ADMIN_PASSWORD there), sent as basic auth; none only when Tap has none. */
  TAP_ADMIN_PASSWORD: optionalSecretFile({ minBytes: 16 }),
  ...postgresFields({ user: "indexer" }),
  ...poolFields({ max: 10, default: 2 }),
});
