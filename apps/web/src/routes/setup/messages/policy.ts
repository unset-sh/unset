import { definePolicy } from "#lib/server/http/policy.ts";

// Setup › Messages: an optional step that only links to the chat page, which runs its own setup.
export const policy = definePolicy({ group: "app", limit: "default", session: "required" });
