import { defineEntrypointConfig, str, url } from "@unset-sh/server-kit";

export const configSchema = defineEntrypointConfig("plugin-runner", {
  CORE_URL: url({ protocols: ["https:", "http:"] }),
  CORE_CA_FILE: { ...str({ pattern: /\/\S+/ }), optional: true },
  PLUGIN_RUNNER_DEBUG: { ...str({ pattern: /\S+/ }), optional: true },
});
