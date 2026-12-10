import { definePolicy } from "#lib/server/http/policy.ts";

// The report form anyone can use, signed in or not: reads at the page limit, a report at the visitor report limit. A
// report's 1500 characters of details take up to 9 bytes each URL-encoded, with a contact address beside them.
export const policy = definePolicy({
  group: "public",
  limit: "default",
  writeLimit: "visitorReport",
  maxBody: 16_384,
  session: "optional",
});
