import { definePolicy } from "#lib/server/http/policy.ts";

// A way to confirm besides a passkey (Setup › Confirmations); the biggest post is an email address or a code.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "codes",
  maxBody: 1024,
  session: "required",
});
