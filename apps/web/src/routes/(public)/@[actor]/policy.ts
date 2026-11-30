import { definePolicy } from "../../../lib/server/http/policy.ts";

// A public profile. No session: the same document for a visitor and a member.
export const policy = definePolicy({
  group: "public",
  limit: "default",
});
