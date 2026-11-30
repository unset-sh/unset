import { definePolicy } from "#lib/server/http/policy.ts";

// A design preview of profile cards. Not a product route.
export const policy = definePolicy({
  group: "public",
  limit: "default",
});
