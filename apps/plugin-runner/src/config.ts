import { defineConfig, int, oneOf, str, url } from "@unset-sh/server-kit";

export const configSchema = defineConfig({
  LISTEN_PORT: int({ min: 1, max: 65535, default: 8080 }),
  CORE_URL: url({ protocols: ["https:", "http:"] }),
  CORE_CA_FILE: { ...str({ pattern: /\/\S+/ }), optional: true },
  UNSET_ENV: { ...oneOf(["dev", "test", "prod"]), optional: true },
  UNSET_COMMIT: { ...str({ pattern: /^[0-9a-f]{40}$/ }), optional: true },
  PLUGIN_RUNNER_DEBUG: { ...str({ pattern: /\S+/ }), optional: true },
});
