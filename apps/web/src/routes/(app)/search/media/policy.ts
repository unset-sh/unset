import { definePolicy } from "#lib/server/http/policy.ts";

// Image batches have their own existing limit; all search media remains member-only.
export const policy = definePolicy({ group: "static", limit: "images", session: "required" });
