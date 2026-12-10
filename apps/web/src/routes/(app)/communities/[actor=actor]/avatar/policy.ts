import { definePolicy } from "#lib/server/http/policy.ts";

// Choosing a community's avatar: a small form POST (a picture draft's id, or none to take it away) from its settings
// page. It writes the community's about record as the group, so it counts against the profile limit, as a save does.
export const policy = definePolicy({
  group: "static",
  limit: "default",
  writeLimit: "profile",
  maxBody: 256,
  session: "required",
});
