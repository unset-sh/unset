import { definePolicy } from "#lib/server/http/policy.ts";

// Web search results for a member: each search reaches SearXNG through the API, under the search limit.
export const policy = definePolicy({ group: "app", limit: "search", session: "required" });
