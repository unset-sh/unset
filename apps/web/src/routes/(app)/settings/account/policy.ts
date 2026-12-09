import { definePolicy } from "#lib/server/http/policy.ts";

// The member's account. The only post is the typed confirmation, well under 1 kB. `onboarding`: a member whose email
// is unconfirmed can still delete their account. The deadline outlasts backend's PDS cleanup (60 s) and the erasure
// after it, so the page never reports a failure for a deletion backend then finishes.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "codes",
  maxBody: 1024,
  deadlineMs: 90_000,
  session: "onboarding",
});
