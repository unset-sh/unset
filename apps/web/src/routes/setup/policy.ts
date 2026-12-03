import { definePolicy } from "#lib/server/http/policy.ts";

// The setup roadmap: what a member has left to set up, read from their profile and passkeys.
export const policy = definePolicy({ group: "app", limit: "default", session: "required" });
