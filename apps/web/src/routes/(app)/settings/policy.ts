import { definePolicy } from "#lib/server/http/policy.ts";

// Keep the settings index behind the same session gate as its detail pages.
export const policy = definePolicy({ group: "app", limit: "default", session: "required" });
