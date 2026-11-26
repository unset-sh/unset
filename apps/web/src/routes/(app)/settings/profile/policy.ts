import { definePolicy } from "../../../../lib/server/http/policy.ts";

// The member's own profile. A save writes to their PDS, so it counts against the profile limit, per member too.
// The largest form the lexicon allows: a name of 640 UTF-8 bytes and a description of 2560, each byte sent as up to
// three characters (%XX) in application/x-www-form-urlencoded, so 9,600 bytes plus the field names.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  maxBody: 12_288,
  session: "required",
});
