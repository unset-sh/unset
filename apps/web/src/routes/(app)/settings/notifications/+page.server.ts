// GET and POST /settings/notifications: which senders' notifications show, and which count on the bell. The API keeps
// them in the member's private space; security is always on. More senders than one form can carry come in parts
// (?at=<a sender in it>), each with a save of its own.
import { fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { changesOf, partOf } from "#lib/notifications/settings-form.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { memberOf, shown } from "#lib/server/route.ts";
import type { NotificationSource } from "#lib/server/accounts/index.ts";
import type { Actions, PageServerLoad } from "./$types";

const shownSource = (each: NotificationSource) =>
  only(each, "source", "locked", "show", "badge", "chosen", "saving", "plugin", "community");

/** The senders of the part the address asks for, and whether they are only as last read. */
const drawn = (read: { readonly sources: readonly NotificationSource[]; readonly old: boolean }, url: URL) => {
  const { sources, part } = partOf(read.sources, url.searchParams.get("at"));
  return { sources: sources.map(shownSource), part, old: read.old };
};

export const load: PageServerLoad = async ({ locals, cookies, url }) => {
  const read = await services().accounts.notificationSettings(memberOf(locals).token, locals.deadline);
  if (read.ok)
    return {
      ...drawn(read, url),
      error: null,
      signInAgain: false,
    };
  return {
    sources: null,
    part: null,
    old: false,
    error: shown(read, cookies),
    signInAgain: read.code === "notifications.renew_sign_in",
  };
};

export const actions = {
  save: async ({ request, locals, cookies, url }) => {
    const changes = changesOf(await request.formData());
    if (changes === null) return fail(400, { error: messageOf("http.bad_request") });
    if (changes === "outdated")
      return fail(ERROR_CODES["http.page_outdated"].status, { error: messageOf("http.page_outdated") });
    if (changes.length === 0) return { saved: true };
    const saved = await services().accounts.setNotificationSettings(memberOf(locals).token, locals.deadline, changes);
    if (!saved.ok) {
      const signInAgain = saved.code === "notifications.renew_sign_in";
      const refused = { error: shown(saved, cookies), signInAgain };
      if (saved.code !== "notifications.settings_conflict") return fail(ERROR_CODES[saved.code].status, refused);
      // The page may be drawn over choices made elsewhere since, so it is drawn again with those.
      const now = await services().accounts.notificationSettings(memberOf(locals).token, locals.deadline);
      return fail(409, { ...refused, ...(now.ok ? drawn(now, url) : {}) });
    }
    return { saved: true, ...drawn(saved, url) };
  },
} satisfies Actions;
