import { definePolicy } from "#lib/server/http/policy.ts";

// Explore: finding people reads the AppView's own index through the API, under the page limit. Visitors may browse it
// too; a member's blocks and mutes are left out. It reads the session, so it is never kept by a shared cache.
export const policy = definePolicy({ group: "app", limit: "default", session: "optional" });
