import { definePolicy } from "#lib/server/http/policy.ts";

// "Create an account" on the sign-in form: a POST at the sign-in limit, like the form's own.
export const policy = definePolicy({
  group: "public",
  limit: "default",
  writeLimit: "login",
  maxBody: 256,
  session: "optional",
});
