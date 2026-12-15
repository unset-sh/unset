// GET and POST /settings/accessibility: motion, text size, contrast, the Read aloud button and hidden counts, kept in this browser's
// `__Host-access` cookie, which the gate puts on every page rendered for the member (hooks.server.ts `themed`). A plain
// form, so it works with no script, and the page it reloads already follows the new choices.
import { fail } from "@sveltejs/kit";
import { type Access, accessOf, accessWords, isTextSize } from "#lib/accessibility.ts";
import { messageOf } from "#lib/errors/index.ts";
import { dropCookie, putCookie } from "#lib/server/sign-in/cookies.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ cookies }) => ({ access: accessOf(cookies.get("__Host-access")) });

export const actions = {
  default: async ({ request, cookies }) => {
    const form = await request.formData();
    const textSize = single(form, "textSize");
    if (!isTextSize(textSize)) return fail(400, { error: messageOf("prefs.invalid") });
    const access: Access = {
      reduceMotion: form.get("reduceMotion") === "on",
      textSize,
      moreContrast: form.get("moreContrast") === "on",
      readAloud: form.get("readAloud") === "on",
      hideCounts: form.get("hideCounts") === "on",
    };
    const words = accessWords(access);
    if (words.length === 0) dropCookie(cookies, "access");
    else putCookie(cookies, "access", words.join("."));
    return { saved: access };
  },
} satisfies Actions;
