import { definePolicy } from "#lib/server/http/policy.ts";

// The consent page an agent's authorization sends the member to. No script: a form with two buttons. Answering counts
// against the security limits, as it changes what may read the member's account.
export const policy = definePolicy({
  group: "public",
  limit: "default",
  writeLimit: "security",
  maxBody: 12_288,
  session: "optional",
});
