import { definePolicy } from "#lib/server/http/policy.ts";

// A library image's file, for anyone: never a page, so the static CSP, and its own limit, since a page of pictures
// asks for many at once (http/limits/policies.ts `images`).
// It reads the session, if any, for a private card's picture.
export const policy = definePolicy({ group: "static", limit: "images", session: "optional" });
