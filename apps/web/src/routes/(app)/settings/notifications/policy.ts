import { definePolicy } from "#lib/server/http/policy.ts";

// The member's notification settings. A save writes to their PDS, so it counts against the profile limit. The form
// holds up to 100 senders, each a name of at most 47 characters and three short fields.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  maxBody: 32_768,
  session: "required",
});
