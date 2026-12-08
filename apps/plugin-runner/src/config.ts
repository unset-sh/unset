import { defineConfig, int, str, url } from "@unset-sh/server-kit";

export const configSchema = defineConfig({
  LISTEN_PORT: int({ min: 1, max: 65535, default: 8080 }),
  CORE_URL: url({ protocols: ["https:", "http:"] }),
  CORE_CA_FILE: { ...str({ pattern: /\/\S+/ }), optional: true },
  PLUGIN_RUNNER_DEBUG: { ...str({ pattern: /\S+/ }), optional: true },
});
