import { definePolicy } from "#lib/server/http/policy.ts";

// The member's own profile. A save writes to their PDS, so it counts against the profile limit, per member too.
// The largest form the lexicon allows: 640 + 2560 UTF-8 bytes, each sent as up to %XX, so 9,600 bytes plus field names.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  maxBody: 12_288,
  session: "required",
});
