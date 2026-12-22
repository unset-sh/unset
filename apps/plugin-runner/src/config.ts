import { defineEntrypointConfig, str } from "@unset-sh/server-kit";

export const configSchema = defineEntrypointConfig("plugin-runner", {
  PLUGIN_RUNNER_DEBUG: { ...str({ pattern: /\S+/ }), optional: true },
});
