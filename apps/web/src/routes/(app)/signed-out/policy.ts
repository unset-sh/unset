import { definePolicy } from "../../../lib/server/http/policy.ts";

// Anyone may read it. Like every page in the shell it runs the shell's script (group `app`) and reads the session, so
// the shell shows the right controls.
export const policy = definePolicy({ group: "app", limit: "default", session: "optional" });
