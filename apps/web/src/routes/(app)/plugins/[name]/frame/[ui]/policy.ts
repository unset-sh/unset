import { definePolicy } from "#lib/server/http/policy.ts";

// A plugin's own UI page, served under the sandboxed plugin CSP (hooks.server.ts) to the member who installed it.
export const policy = definePolicy({
  group: "static",
  limit: "default",
  session: "required",
  pluginFrame: true,
});
