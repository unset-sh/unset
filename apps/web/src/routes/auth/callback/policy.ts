import { definePolicy } from "../../../lib/server/http/policy.ts";

// A GET that changes state, bound to the browser by its nonce cookie, not by the Origin check; at the sign-in limit.
// Backend's redirect URI (WEB_ORIGIN/auth/callback). The answer is a redirect and runs no script.
export const policy = definePolicy({ group: "public", limit: "login" });
