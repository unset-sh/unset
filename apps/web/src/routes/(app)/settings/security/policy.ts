import { definePolicy } from "#lib/server/http/policy.ts";

// The member's passkeys and security keys. The biggest post is an authenticator's answer, form-encoded: WebAuthn's
// RegistrationResponseJSON with "none" attestation, about 1.2 kB from Chromium (measured 2026-11-26), so 8 kB is ample.
// Sending and checking codes (and the passkey step, which confirms the same way) take the strict codes limit; every
// other change takes the page's own.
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
