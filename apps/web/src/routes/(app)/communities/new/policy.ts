import { definePolicy } from "#lib/server/http/policy.ts";

// Founding a community: a name and a handle, from a member.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  maxBody: 1_024,
  session: "required",
});
