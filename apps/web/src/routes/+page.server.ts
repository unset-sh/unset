// The page at /: the visitor's, or a signed-in member's. The member page's Appearance buttons post here and keep the
// choice in the same `__Host-theme` cookie as Settings › Appearance.
import { fail } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";
import { messageOf } from "#lib/errors/index.ts";
import { config } from "#lib/server/runtime.ts";
import { homeSeo } from "#lib/server/seo.ts";
import { putCookie } from "#lib/server/sign-in/cookies.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import { isTheme, themeOr } from "#lib/theme.ts";

export const load: PageServerLoad = ({ locals, cookies }) => {
  const seo = homeSeo(config);
  locals.searchVisible = seo.indexable;
  const theme = cookies.get("__Host-theme");
  return { seo, theme: themeOr(theme), signedIn: locals.member !== undefined };
};

export const actions = {
  theme: async ({ request, cookies }) => {
    const theme = single(await request.formData(), "theme");
    if (!isTheme(theme)) return fail(400, { error: messageOf("prefs.invalid") });
    putCookie(cookies, "theme", theme);
    return { saved: theme };
  },
} satisfies Actions;
