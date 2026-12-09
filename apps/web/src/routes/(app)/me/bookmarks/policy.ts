import { definePolicy } from "#lib/server/http/policy.ts";

// The member's bookmarks. Removing one writes to their PDS; its form is one record key.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  maxBody: 1024,
  session: "required",
});
