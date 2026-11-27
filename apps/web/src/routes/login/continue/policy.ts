import { definePolicy } from "../../../lib/server/http/policy.ts";

// Reads this browser's own Strict cookie, so it is private and never stored. No script: a meta refresh and a link.
// The load sets the private cache header, because a public group does not.
export const policy = definePolicy({ group: "public", limit: "default" });
