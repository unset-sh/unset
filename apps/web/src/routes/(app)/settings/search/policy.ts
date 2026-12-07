import { definePolicy } from "#lib/server/http/policy.ts";

// Up to 500 source choices and 1,000 unavailable override removals, each at most 100 characters.
// Form URL encoding can use 12 bytes per Unicode character; 2 MiB covers that bounded form plus its fields.
// Other settings routes keep their own smaller limits.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  maxBody: 2 * 1024 * 1024,
  session: "required",
});
