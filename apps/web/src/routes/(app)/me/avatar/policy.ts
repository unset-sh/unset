import { definePolicy } from "#lib/server/http/policy.ts";

// Choosing the avatar: a small form POST (a picture draft's id, or none to go back to the generated avatar) from the
// member's own pages. It writes their profile record, so it counts against the profile limit, as a save does.
export const policy = definePolicy({
  group: "static",
  limit: "default",
  writeLimit: "profile",
  maxBody: 256,
  session: "required",
});
