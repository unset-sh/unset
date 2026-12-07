import { definePolicy } from "#lib/server/http/policy.ts";

// What the chat hop could not do, and the passkey step it may need first. It runs script (the passkey prompt), and
// unset.sh's own chat box frame may show it, since the hop it follows ran in that frame. The biggest post is an
// authenticator's AuthenticationResponseJSON, form-encoded, well under 8 kB.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "codes",
  maxBody: 8192,
  session: "optional",
  framable: true,
});
