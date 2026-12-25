// GET and POST /settings/appearance: the member's theme, kept in this browser's `__Host-theme` cookie, which the gate
// applies to every page rendered for them (hooks.server.ts `themed`), and their page's look (the page record's `style`),
// kept in their repo through the API so it travels with the account. Plain forms, so both work with no script. A refused
// look comes back as it was chosen (`attempted`), over what the page has now.
import { fail } from "@sveltejs/kit";
import { AppError, messageOf } from "#lib/errors/index.ts";
import { isAccent, isTypography, type PageStyle } from "#lib/page-style/choices.ts";
import { services } from "#lib/server/compose.ts";
import { memberOf } from "#lib/server/route.ts";
import { putCookie } from "#lib/server/sign-in/cookies.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import { isTheme, themeOr } from "#lib/theme.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ request, cookies, locals }) => {
  const theme = cookies.get("__Host-theme");
  const look = await services()
    .accounts.style(memberOf(locals).token, locals.deadline)
    .catch((cause: unknown) => {
      // The page after a save still shows what was chosen when the look cannot be read.
      if (request.method === "POST" && cause instanceof AppError && cause.code === "service.unavailable") return null;
      throw cause;
    });
  return {
    theme: themeOr(theme),
    pageStyle: look?.ok === true ? look.style : null,
  };
};

export const actions = {
  default: async ({ request, cookies, locals }) => {
    const form = await request.formData();
    if (!form.has("accent") && !form.has("typography")) {
      const theme = single(form, "theme");
      if (!isTheme(theme)) return fail(400, { error: messageOf("prefs.invalid") });
      const unchanged = cookies.get("__Host-theme") === theme;
      putCookie(cookies, "theme", theme);
      return { saved: theme, unchanged };
    }
    const accent = single(form, "accent");
    const typography = single(form, "typography");
    if (!isAccent(accent) || !isTypography(typography)) {
      return fail(400, { styleError: messageOf("prefs.invalid") });
    }
    // The version the choice was made over, empty for no look yet. A form that names none, as one from an older page, or
    // two is refused as one over an older version is.
    const cid = single(form, "was-cid");
    const edit: Partial<{ -readonly [K in keyof PageStyle]: PageStyle[K] }> = {};
    const was = { accent: single(form, "was-accent"), typography: single(form, "was-typography") };
    if (accent !== was.accent) edit.accent = accent;
    if (typography !== was.typography) edit.typography = typography;
    if (Object.keys(edit).length === 0) return { styleSaved: { accent, typography, cid }, unchanged: true };
    const saved =
      cid === null
        ? { ok: false as const, code: "style.conflict" as const }
        : await services().accounts.setStyle(memberOf(locals).token, { ...edit, cid }, locals.deadline);
    if (!saved.ok) {
      const refused = { styleError: messageOf(saved.code), attempted: edit };
      // What the form was opened on, so the page never takes a newer look for it unsaid.
      const opened =
        isAccent(was.accent) && isTypography(was.typography)
          ? { opened: { accent: was.accent, typography: was.typography, cid } }
          : {};
      if (saved.code === "style.no_page") return fail(409, { ...refused, ...opened, noPage: true });
      if (saved.code !== "style.conflict") return fail(400, { ...refused, ...opened });
      const now = await services()
        .accounts.style(memberOf(locals).token, locals.deadline)
        .catch(() => null);
      return fail(409, { ...refused, ...(now?.ok === true ? { current: now.style } : opened) });
    }
    return { styleSaved: saved.style };
  },
} satisfies Actions;
