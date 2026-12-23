// GET and POST /settings/notifications: which senders' notifications show, and which count on the bell. The API keeps
// them in the member's private space; security is always on.
import { fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { changesOf } from "#lib/notifications/settings-form.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { memberOf, shown } from "#lib/server/route.ts";
import type { NotificationSource } from "#lib/server/accounts/index.ts";
import type { Actions, PageServerLoad } from "./$types";

const shownSource = (each: NotificationSource) =>
  only(each, "source", "locked", "show", "badge", "chosen", "saving", "plugin", "community");

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const read = await services().accounts.notificationSettings(memberOf(locals).token, locals.deadline);
  if (read.ok)
    return {
      sources: read.sources.map(shownSource),
      old: read.old,
      error: null,
      signInAgain: false,
    };
  return {
    sources: null,
    old: false,
    error: shown(read, cookies),
    signInAgain: read.code === "notifications.renew_sign_in",
  };
};

export const actions = {
  save: async ({ request, locals, cookies }) => {
    const changes = changesOf(await request.formData());
    if (changes === null) return fail(400, { error: messageOf("http.bad_request") });
    if (changes.length === 0) return { saved: true };
    const saved = await services().accounts.setNotificationSettings(memberOf(locals).token, locals.deadline, changes);
    if (!saved.ok) {
      const signInAgain = saved.code === "notifications.renew_sign_in";
      const refused = { error: shown(saved, cookies), signInAgain };
      if (saved.code !== "notifications.settings_conflict") return fail(ERROR_CODES[saved.code].status, refused);
      // The page may be drawn over choices made elsewhere since, so it is drawn again with those.
      const now = await services().accounts.notificationSettings(memberOf(locals).token, locals.deadline);
      return fail(409, { ...refused, ...(now.ok ? { sources: now.sources.map(shownSource), old: now.old } : {}) });
    }
    return { saved: true, sources: saved.sources.map(shownSource), old: saved.old };
  },
} satisfies Actions;
