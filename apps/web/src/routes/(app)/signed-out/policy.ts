import { definePolicy } from "../../../lib/server/policy.ts";

// Anyone may read it. It reads the session, as every page in the shell does, so the shell shows the right controls.
export const policy = definePolicy({ group: "public", limit: "default", session: "optional" });
