import { definePolicy } from "#lib/server/http/policy.ts";

// POST only, from our own form (SvelteKit's Origin check), at the sign-in limit. It reads the session it replaces.
export const policy = definePolicy({
  group: "public",
  limit: "default",
  writeLimit: "login",
  maxBody: 1024,
  session: "required",
});
