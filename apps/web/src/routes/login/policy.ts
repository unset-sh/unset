import { definePolicy } from "../../lib/server/http/policy.ts";

// The sign-in form: reads at the page limit, the POST at the sign-in limit. It reads the session, so a member who is
// already signed in goes to their profile.
export const policy = definePolicy({
  // The form is a document with no script (routes/+layout.ts sets csr = false; this page does not turn it on).
  group: "public",
  limit: "default",
  writeLimit: "login",
  maxBody: 2048,
  session: "optional",
});
