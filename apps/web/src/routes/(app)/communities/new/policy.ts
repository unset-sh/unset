import { definePolicy } from "#lib/server/http/policy.ts";

export const policy = definePolicy({ group: "app", limit: "default", session: "required" });
