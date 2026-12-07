import { definePolicy } from "#lib/server/http/policy.ts";

// The member's accessibility choices. A save only sets a cookie in this browser, so it counts against the default
// limit; its form is a few short fields.
export const policy = definePolicy({ group: "app", limit: "default", maxBody: 1024, session: "required" });
