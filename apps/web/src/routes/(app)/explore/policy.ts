import { definePolicy } from "#lib/server/http/policy.ts";

// Explore, for a member: finding people reads the AppView's own index through the API, under the page limit.
export const policy = definePolicy({ group: "app", limit: "default", session: "required" });
