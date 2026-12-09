import { definePolicy } from "#lib/server/http/policy.ts";

// A community as anyone sees it: signed-out visitors too, and a member inside their own shell, where its join and
// leave forms post back here, its bookmark form an at:// address and a key, and an admin's add-card form a text
// card of up to TEXT_LIMIT characters.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  session: "optional",
  writeLimit: "profile",
  maxBody: 64 * 1024,
});
