import { definePolicy } from "#lib/server/http/policy.ts";

// The member's passkeys and security keys. The biggest post is an authenticator's answer (about 1.2 kB from
// Chromium), so 8 kB is ample. Sending and checking codes take the strict codes limit; other changes the page's own.
const CODES = [
  "passkeyOptions",
  "passkeyCheck",
  "confirmCodeSend",
  "codeCheck",
  "authStart",
  "authFinish",
  "emailStart",
  "emailVerify",
] as const;

export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "security",
  actionLimits: Object.fromEntries(CODES.map((action) => [action, "codes"])),
  maxBody: 8192,
  session: "required",
});
