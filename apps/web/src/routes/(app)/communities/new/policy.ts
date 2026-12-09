import { definePolicy } from "#lib/server/http/policy.ts";

// The form: a name, an address, a description of up to 300 characters and how people join, URL-encoded.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "communities",
  session: "required",
  maxBody: 8_192,
});
