import { definePolicy } from "#lib/server/http/policy.ts";

// Where a sign-in lands: a redirect only, after reading the member's profile and passkeys.
export const policy = definePolicy({ group: "static", limit: "default", session: "required" });
