import { definePolicy } from "../../../lib/server/http/policy.ts";

// The member's inbox. Reading uses the page limit. Dismissing and marking seen are posts: 120 a minute per member.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "notifications",
  maxBody: 4_096,
  session: "required",
});
