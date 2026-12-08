import { definePolicy } from "#lib/server/http/policy.ts";

// Home: anyone may read it. It runs the shell's script (group `app`), and reads the session so the shell can show a
// member their own controls, so the gate sends it private and never stored (hooks.server.ts withGroupHeaders). Its one
// form, hiding the passkey reminder, only sets a cookie in this browser and has no fields.
export const policy = definePolicy({ group: "app", limit: "default", maxBody: 1024, session: "optional" });
