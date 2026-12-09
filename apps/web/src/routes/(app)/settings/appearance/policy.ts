import { definePolicy } from "#lib/server/http/policy.ts";

// The member's theme (a cookie in this browser) and their page's look (one small record). Both forms are a few short
// fields, so the default limit fits.
export const policy = definePolicy({ group: "app", limit: "default", maxBody: 1024, session: "required" });
