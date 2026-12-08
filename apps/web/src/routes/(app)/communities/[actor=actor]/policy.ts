import { definePolicy } from "#lib/server/http/policy.ts";

// A community as anyone sees it: signed-out visitors too, and a member inside their own shell.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  session: "optional",
});
