import { definePolicy } from "#lib/server/http/policy.ts";

// The welcome page is public and never reads a session. The app shell starts at /home.
export const policy = definePolicy({ group: "app", limit: "default", search: true });
