import { definePolicy } from "../../../../lib/server/http/policy.ts";

// The member's signed-in browsers. The only post is a session's id, well under 1 kB.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  maxBody: 1024,
  session: "required",
});
