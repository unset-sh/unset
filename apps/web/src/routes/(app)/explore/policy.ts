import { definePolicy } from "#lib/server/http/policy.ts";

// Explore, for a member: finding people reads the AppView's index through the API, under the search limit.
export const policy = definePolicy({ group: "app", limit: "search", session: "required" });
