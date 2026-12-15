import { definePolicy } from "#lib/server/http/policy.ts";
import { MAX_SAVE_BYTES } from "#lib/page-editor/limits.ts";

// The member's own page. The shell's client runs here so the markdown editor can mount. A visitor goes to sign in.
export const policy = definePolicy({
  group: "app",
  limit: "default",
  writeLimit: "profile",
  maxBody: MAX_SAVE_BYTES,
  session: "required",
});
