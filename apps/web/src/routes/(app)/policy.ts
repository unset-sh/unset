import { definePolicy } from "../../lib/server/policy.ts";

// Home: anyone may read it. It reads the session so the shell can show a member their own controls; that makes each
// copy personal, so the gate sends it private and never stored (hooks.server.ts withGroupHeaders).
export const policy = definePolicy({ group: "public", limit: "default", session: "optional" });
