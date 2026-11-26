import { definePolicy } from "../../../../lib/server/http/policy.ts";

// The member's theme. A save only sets a cookie in this browser, so it counts against the default limit; its form is
// one short field.
export const policy = definePolicy({ group: "app", limit: "default", maxBody: 1024, session: "required" });
