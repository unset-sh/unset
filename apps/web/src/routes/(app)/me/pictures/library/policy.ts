import { definePolicy } from "#lib/server/http/policy.ts";

// The member's pictures for the card editor's chooser: a list to read, and a draft of one of them, whose post is a
// record key and CID, well under 1 kB. A draft counts against the profile write limit, as an upload does.
export const policy = definePolicy({
  group: "static",
  limit: "default",
  writeLimit: "profile",
  maxBody: 1024,
  session: "required",
});
