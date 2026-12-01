import { definePolicy } from "#lib/server/http/policy.ts";
import { MAX_UPLOAD_BODY } from "./limits.ts";

// The owner page's picture upload: a POST from the member's own page (SvelteKit's Origin check), its body one picture.
// Only this route takes 30 MB; the page's Save keeps its own small limit. An upload counts against the profile write
// limit, like a save, and backend allows 50 a day. Its deadline covers sending the picture and backend converting it
// (apps/api IMAGE_WORKER_TIMEOUT_MS, 30 s by default).
export const policy = definePolicy({
  group: "static",
  limit: "default",
  writeLimit: "profile",
  maxBody: MAX_UPLOAD_BODY,
  deadlineMs: 60_000,
  session: "required",
});
