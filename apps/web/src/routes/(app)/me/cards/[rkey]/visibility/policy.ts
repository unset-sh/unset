import { definePolicy } from "#lib/server/http/policy.ts";

// Choosing who sees one card, from the editor's card menu: a small form POST that may move the card between the
// member's repo and their personal space, so it counts against the profile write limit, as a save does.
export const policy = definePolicy({
  group: "static",
  limit: "default",
  writeLimit: "profile",
  maxBody: 512,
  session: "required",
});
