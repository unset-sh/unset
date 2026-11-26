import { definePolicy } from "../../../lib/server/policy.ts";

// `/settings` only names its first page, so it reads no session (the old app's routes/settings/policy.ts).
export const policy = definePolicy({ group: "app", limit: "default" });
