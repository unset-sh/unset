import { definePolicy } from "#lib/server/http/policy.ts";

// Four private preference fields; API preserves all unrelated preferences.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  maxBody: 2048,
  session: "required",
});
