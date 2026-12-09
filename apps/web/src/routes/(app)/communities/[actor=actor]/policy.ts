import { definePolicy } from "#lib/server/http/policy.ts";

// A community as anyone sees it: signed-out visitors too, and a member inside their own shell, where its join and
// leave forms post back here with no fields of their own, and its bookmark form with an at:// address and a key.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  session: "optional",
  writeLimit: "profile",
  maxBody: 1024,
});
