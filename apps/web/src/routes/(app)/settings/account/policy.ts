import { definePolicy } from "#lib/server/http/policy.ts";

// The member's account: who they are, signing out, and deleting it. The only post is the typed confirmation, a handle
// or a DID, well under 1 kB. `onboarding`: a member whose email is not confirmed can still delete their account here.
// The deadline outlasts backend's PDS cleanup (60 s, space-repo.ts CLEANUP_MS) and the erasure after it, so the page
// never reports a failure for a deletion backend then finishes.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "codes",
  maxBody: 1024,
  deadlineMs: 90_000,
  session: "onboarding",
});
