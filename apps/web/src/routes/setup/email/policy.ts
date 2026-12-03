import { definePolicy } from "#lib/server/http/policy.ts";

// A setup page (group `app`, as the setup layout runs the client). It needs a member, and is where the confirmed-email
// gate sends one, so the gate does not apply here (`onboarding`). A check asks the member's sign-in server, so it counts against the
// member's own budget, as a profile save does.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  maxBody: 256,
  session: "onboarding",
});
