import { definePolicy } from "#lib/server/http/policy.ts";

// A member's chosen avatar, for anyone: never a page, so the static CSP, and the images limit, as a library image has.
export const policy = definePolicy({ group: "static", limit: "images" });
