import { definePolicy } from "#lib/server/http/policy.ts";

// The member's data export as a file: a read with no body.
export const policy = definePolicy({
  group: "static",
  limit: "default",
  session: "required",
});
