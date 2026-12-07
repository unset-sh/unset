import { definePolicy } from "#lib/server/http/policy.ts";

// A plugin's page: its UI in a sandboxed frame, and the action its frame's requests go through. A post is the input
// the plugin's UI sends to its backend, kept small; each starts a container, so posts count per member.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "plugins",
  maxBody: 16_384,
  session: "required",
  pluginHost: true,
});
