import { definePolicy } from "#lib/server/http/policy.ts";

// POST only, from our own form (SvelteKit's Origin check). It reads the session it replaces, and counts per member, as
// the sign-in limit's key cookie expires sooner than a session.
export const policy = definePolicy({
  group: "public",
  limit: "default",
  writeLimit: "signInAgain",
  maxBody: 1024,
  session: "required",
});
