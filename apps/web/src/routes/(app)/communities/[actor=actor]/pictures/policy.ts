import { definePolicy } from "#lib/server/http/policy.ts";

// A community tab's pictures for the card editor's chooser: a list to read, for a signed-in admin.
export const policy = definePolicy({ group: "static", limit: "default", session: "required" });
