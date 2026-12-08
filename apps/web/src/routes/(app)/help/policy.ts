import { definePolicy } from "#lib/server/http/policy.ts";

// Help: anyone may read it, inside the shell. No form and no script of its own.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  session: "optional",
});
