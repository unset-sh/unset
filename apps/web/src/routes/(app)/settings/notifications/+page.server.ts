// GET and POST /settings/notifications: which senders' notifications show, and which count on the bell. The API keeps
// them in the member's private space; security is always on.
import { fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { changesOf } from "#lib/notifications/settings-form.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { memberOf, shown } from "#lib/server/route.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const read = await services().accounts.notificationSettings(memberOf(locals).token, locals.deadline);
  if (read.ok)
    return {
      sources: read.sources.map((each) => only(each, "source", "locked", "show", "badge", "plugin", "community")),
      error: null,
      signInAgain: false,
    };
  return { sources: null, error: shown(read, cookies), signInAgain: read.code === "notifications.renew_sign_in" };
};

export const actions = {
  save: async ({ request, locals, cookies }) => {
    const changes = changesOf(await request.formData());
    if (changes === null) return fail(400, { error: messageOf("http.bad_request") });
    if (changes.length === 0) return { saved: true };
    const saved = await services().accounts.setNotificationSettings(memberOf(locals).token, locals.deadline, changes);
    if (!saved.ok) {
      const signInAgain = saved.code === "notifications.renew_sign_in";
      return fail(ERROR_CODES[saved.code].status, { error: shown(saved, cookies), signInAgain });
    }
    return {
      saved: true,
      sources: saved.sources.map((each) => only(each, "source", "locked", "show", "badge", "plugin", "community")),
    };
  },
} satisfies Actions;
