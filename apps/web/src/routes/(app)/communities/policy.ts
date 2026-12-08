import { definePolicy } from "#lib/server/http/policy.ts";

// Communities: a member's own, as the group host lists them for them; a visitor reads what communities are.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  session: "optional",
});
