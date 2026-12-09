import { definePolicy } from "#lib/server/http/policy.ts";

// A community's settings, for its admins: how people join, or its request form of up to 10 rules and 5 questions.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "communities",
  session: "required",
  maxBody: 64 * 1024,
});
