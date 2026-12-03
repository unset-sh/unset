import { definePolicy } from "#lib/server/http/policy.ts";

// The terms, the privacy notice and our domains: public documents with no script and no session, kept out of search.
export const policy = definePolicy({ group: "public", limit: "default" });
