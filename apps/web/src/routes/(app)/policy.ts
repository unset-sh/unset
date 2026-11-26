import { definePolicy } from "../../lib/server/policy.ts";

// Home: anyone may read it. It runs the shell's script (group `app`), and reads the session so the shell can show a
// member their own controls, so the gate sends it private and never stored (hooks.server.ts withGroupHeaders).
export const policy = definePolicy({ group: "app", limit: "default", session: "optional" });
