import { definePolicy } from "#lib/server/http/policy.ts";

// The article card's autofill: one address, well under 4 kB. Backend fetches the page, so it counts against the
// profile write limit, as an upload does.
export const policy = definePolicy({
  group: "static",
  limit: "default",
  writeLimit: "profile",
  maxBody: 4096,
  session: "required",
});
