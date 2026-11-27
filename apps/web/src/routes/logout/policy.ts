import { definePolicy } from "../../lib/server/http/policy.ts";

// POST only, from our own form: SvelteKit's Origin check, so neither a link nor another site signs a member out.
// The answer is a redirect and runs no script.
export const policy = definePolicy({ group: "public", limit: "default", maxBody: 1024 });
