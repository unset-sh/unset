import { definePolicy } from "#lib/server/http/policy.ts";

// Who sees the member's profile. A save writes to their PDS, so it counts against the profile limit, per member too.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  // The Search and AI form: two switches and up to 270 characters of text, percent-encoded.
  maxBody: 8192,
  session: "required",
});
