import { definePolicy } from "#lib/server/http/policy.ts";

// The accounts the member blocked and muted. Lifting one writes to their PDS, so it counts against the profile limit;
// its form is a DID and one word.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  maxBody: 4096,
  session: "required",
});
