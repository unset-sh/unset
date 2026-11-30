import { definePolicy } from "#lib/server/http/policy.ts";

// A public profile: anyone may read it, and a member sees it inside their own shell, so the page reads the session.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  session: "optional",
});
