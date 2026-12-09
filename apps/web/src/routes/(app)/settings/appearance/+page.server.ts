// GET and POST /settings/appearance: the member's theme, kept in this browser's `__Host-theme` cookie, which the gate
// applies to every page rendered for them (hooks.server.ts `themed`), and their page's look (sh.unset.actor.style),
// kept in their repo through the API so it travels with the account. Plain forms, so both work with no script.
import { fail } from "@sveltejs/kit";
import { messageOf } from "#lib/errors/index.ts";
import { isAccent, isTypography, type PageStyle } from "#lib/page-style/choices.ts";
import { services } from "#lib/server/compose.ts";
import { memberOf } from "#lib/server/route.ts";
import { putCookie } from "#lib/server/sign-in/cookies.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import { isTheme, themeOr } from "#lib/theme.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ cookies, locals }) => {
  const theme = cookies.get("__Host-theme");
  const look = await services().accounts.style(memberOf(locals).token, locals.deadline);
  return {
    theme: themeOr(theme),
    pageStyle: look.ok ? look.style : null,
    styleError: look.ok ? null : messageOf(look.code),
  };
};

export const actions: Actions = {
  default: async ({ request, cookies, locals }) => {
    const form = await request.formData();
    if (!form.has("accent") && !form.has("typography")) {
      const theme = single(form, "theme");
      if (!isTheme(theme)) return fail(400, { error: messageOf("prefs.invalid") });
      putCookie(cookies, "theme", theme);
      return { saved: theme };
    }
    const accent = single(form, "accent");
    const typography = single(form, "typography");
    if (!isAccent(accent) || !isTypography(typography)) {
      return fail(400, { styleError: messageOf("prefs.invalid") });
    }
    const edit: Partial<{ -readonly [K in keyof PageStyle]: PageStyle[K] }> = {};
    if (accent !== single(form, "was-accent")) edit.accent = accent;
    if (typography !== single(form, "was-typography")) edit.typography = typography;
    if (Object.keys(edit).length === 0) return { styleSaved: { accent, typography } };
    const saved = await services().accounts.setStyle(memberOf(locals).token, edit, locals.deadline);
    if (!saved.ok)
      return fail(saved.code === "style.conflict" ? 409 : 400, {
        styleError: messageOf(saved.code),
      });
    return { styleSaved: saved.style };
  },
};
