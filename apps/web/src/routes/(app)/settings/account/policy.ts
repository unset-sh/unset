import { definePolicy } from "#lib/server/http/policy.ts";

// The member's account: who they are, signing out, and deleting it. The only post is the typed confirmation, a handle
// or a DID, well under 1 kB. `onboarding`: a member whose email is not confirmed can still delete their account here.
export const policy = definePolicy({ group: "app", limit: "default", maxBody: 1024, session: "onboarding" });
