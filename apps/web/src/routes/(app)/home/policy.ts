import { definePolicy } from "#lib/server/http/policy.ts";

// Home: anyone may read it. It runs the shell's script (group `app`), and reads the session so the shell can show a
// member their own controls, so the gate sends it private and never stored (hooks.server.ts withGroupHeaders). Its forms
// hide the passkey reminder or the "Get started" card, or take or end a break; each only sets a cookie in this browser,
// and only "Take a break" has a field, the number of days.
export const policy = definePolicy({ group: "app", limit: "default", maxBody: 1024, session: "optional" });
