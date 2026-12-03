import { definePolicy } from "#lib/server/http/policy.ts";

// The welcome page is public, and reads the session only to offer a signed-in member their home instead of Sign in
// and Preview the early app. The app shell starts at /home.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  maxBody: 1024,
  search: true,
  session: "optional",
});
