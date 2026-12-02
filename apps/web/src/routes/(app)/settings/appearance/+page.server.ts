// GET and POST /settings/appearance: the member's theme, kept in this browser's `__Host-theme` cookie, which the gate
// applies to every page rendered for them (hooks.server.ts `themed`). A plain form, so it
// works with no script, and the page it reloads already wears the new theme.
import { fail } from "@sveltejs/kit";
import { messageOf } from "#lib/errors/index.ts";
import { putCookie } from "#lib/server/sign-in/cookies.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import { isTheme } from "#lib/theme.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ cookies }) => {
  const theme = cookies.get("__Host-theme");
  return { theme: isTheme(theme) ? theme : "dark" };
};

export const actions: Actions = {
  default: async ({ request, cookies }) => {
    const theme = single(await request.formData(), "theme");
    if (!isTheme(theme)) return fail(400, { error: messageOf("prefs.invalid") });
    putCookie(cookies, "theme", theme);
    return { saved: theme };
  },
};
