import { definePolicy } from "#lib/server/http/policy.ts";

// Deleting the old messages chat key resets kept. The biggest post is the passkey step's answer, form-encoded: an
// AuthenticationResponseJSON with its chat-less fields, well under the Security page's 8 kB.
export const policy = definePolicy({ group: "app", limit: "default", maxBody: 8192, session: "required" });
