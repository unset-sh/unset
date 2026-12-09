import { definePolicy } from "#lib/server/http/policy.ts";
import { MAX_UPLOAD_BODY, UPLOAD_DEADLINE_MS } from "./limits.ts";

// The owner page's picture upload, one picture per body. Only this route takes 30 MB. It counts against the profile
// write limit like a save, and backend allows 50 a day. The deadline covers receiving and converting (limits.ts).
export const policy = definePolicy({
  group: "static",
  limit: "default",
  writeLimit: "profile",
  maxBody: MAX_UPLOAD_BODY,
  deadlineMs: UPLOAD_DEADLINE_MS,
  session: "required",
});
