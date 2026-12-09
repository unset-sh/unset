import { definePolicy } from "#lib/server/http/policy.ts";

// Home: anyone may read it. It runs the shell's script (group `app`), and reads the session so the shell can show a
// member their own controls, so the gate sends it private and never stored (hooks.server.ts withGroupHeaders). Its two
// forms, hiding the passkey reminder and the "Get started" card, only set a cookie in this browser and have no fields.
export const policy = definePolicy({ group: "app", limit: "default", maxBody: 1024, session: "optional" });
