import { definePolicy } from "#lib/server/http/policy.ts";

// The palette's live people suggestions: unset's own index through the API, so the page limit, not web search's.
export const policy = definePolicy({ group: "app", limit: "default", session: "required" });
