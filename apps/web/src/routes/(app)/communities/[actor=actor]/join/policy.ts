import { definePolicy } from "#lib/server/http/policy.ts";

// A community's request form: up to five answers of up to 250 characters, URL-encoded.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "communities",
  session: "required",
  maxBody: 16_384,
});
