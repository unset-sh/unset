import { definePolicy } from "#lib/server/http/policy.ts";

// A community's settings, for its admins: how people join, one choice, URL-encoded.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "communities",
  session: "required",
  maxBody: 1_024,
});
