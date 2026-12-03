import { definePolicy } from "#lib/server/http/policy.ts";

// The member's pictures. The only post is a picture's store and record key, well under 1 kB.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  maxBody: 1024,
  session: "required",
});
