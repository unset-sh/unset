import { definePolicy } from "#lib/server/http/policy.ts";

// A public profile: anyone may read it, and a member sees it inside their own shell, so the page reads the session.
// It may be indexed when its load says so: the member's page is public and they let search engines list it.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  search: true,
  session: "optional",
  // A signed-in visitor's follow and friend forms, and a report whose 2000 characters of details take up to 9 bytes
  // each URL-encoded.
  writeLimit: "profile",
  maxBody: 20_480,
  // Embed cards frame their players, once the viewer lets them.
  embedHost: true,
  // Alex (2026-12-08): a visitor's copy may be a minute behind a visibility or audience change.
  visitorCacheSeconds: 60,
});
