// The indexer's configuration, read once at boot; the database and Tap passwords come only from `<KEY>_FILE`.
import { defineEntrypointConfig, int, optionalSecretFile, poolFields, postgresFields, url } from "@unset-sh/server-kit";

export const configSchema = defineEntrypointConfig("indexer", {
  /** Tap's HTTP and WebSocket base, http://tap:2480 on the internal network. */
  TAP_URL: url({ protocols: ["http:", "https:"] }),
  /** Tap's admin password (TAP_ADMIN_PASSWORD there), sent as basic auth; none only when Tap has none. */
  TAP_ADMIN_PASSWORD: optionalSecretFile({ minBytes: 16 }),
  ...postgresFields({ user: "indexer" }),
  ...poolFields({ max: 10, default: 2 }),
  /** The image's health probe: plain HTTP on 127.0.0.1 inside the container (server-kit `probeAnswer`). */
  PROBE_PORT: int({ min: 1024, max: 65535, default: 8081 }),
});
