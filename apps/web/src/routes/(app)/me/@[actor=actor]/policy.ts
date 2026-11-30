import { definePolicy } from "#lib/server/http/policy.ts";

// The member's own page. The shell's client runs here so the markdown editor can mount. A visitor goes to sign in.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  maxBody: 24_576,
  session: "required",
});
