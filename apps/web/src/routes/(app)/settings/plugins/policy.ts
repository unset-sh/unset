import { definePolicy } from "#lib/server/http/policy.ts";

// The plugins Core offers and the member's installations. A post is a plugin name and a few operation names.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  maxBody: 4096,
  session: "required",
});
