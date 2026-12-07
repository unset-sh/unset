import { definePolicy } from "#lib/server/http/policy.ts";

// The member's passkeys and security keys. The biggest post is an authenticator's answer, form-encoded: WebAuthn's
// RegistrationResponseJSON with "none" attestation, about 1.2 kB from Chromium (measured 2026-11-26), so 8 kB is ample.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "codes",
  maxBody: 8192,
  session: "required",
});
