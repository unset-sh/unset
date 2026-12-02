import { definePolicy } from "#lib/server/http/policy.ts";

// The palette's live results, as JSON: the same search as the page, under the same limit.
export const policy = definePolicy({ group: "static", limit: "search", session: "required" });
