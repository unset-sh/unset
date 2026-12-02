// GET and POST /settings/privacy: who sees the member's page, and whether their follows and friends have public copies,
// and a form to choose. Backend keeps the audience on the member's main page (sh.unset.actor.page/self) and the two
// opt-ins in their preferences, in their private space; a session that has ended sends the member to sign in again.
// The opt-ins are read apart: a sign-in from before the private space was granted still sees and saves the audience.
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import type { Refusal, Visibility } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

/** The audiences a member can choose; `signed-in` and `owner-only` are older values the API still reads. */
const AUDIENCES: ReadonlySet<string> = new Set<Visibility>(["public", "followers", "friends", "chosen", "only-me"]);

/** The gate let only a member through (policy `session: "required"`); anything else is a wiring bug. */
function memberOf(locals: App.Locals): Member {
  if (locals.member === undefined) throw new Error("privacy: reached without a session");
  return locals.member;
}

/** A gone session clears the cookie and goes to sign in; any other refusal is the text the page shows. */
function shown(refusal: Refusal, cookies: Cookies): string {
  if (refusal.sessionEnded) {
    dropCookie(cookies, "session");
    redirect(303, withErrorParam("/login", refusal.code));
  }
  return messageOf(refusal.code);
}

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = memberOf(locals);
  const accounts = services().accounts;
  const [read, preferences] = await Promise.all([
    accounts.visibility(member.token, locals.deadline),
    // The opt-ins are optional here: backend failing to answer for them leaves the audience usable.
    accounts.preferences(member.token, locals.deadline).catch(() => null),
  ]);
  if (!read.ok) return { visibility: null, lists: null, listsError: null, error: shown(read, cookies) };
  // Older values read as what they now mean: `owner-only` is only-me, and nobody new is offered `signed-in`.
  const visibility = read.visibility === "owner-only" ? "only-me" : read.visibility;
  if (preferences === null || !preferences.ok) {
    const listsError = preferences === null ? messageOf("privacy.unavailable") : shown(preferences, cookies);
    return { visibility, lists: null, listsError, error: null };
  }
  const { publicFollows, publicFriends } = preferences.preferences;
  return { visibility, lists: { publicFollows, publicFriends }, listsError: null, error: null };
};

export const actions: Actions = {
  default: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const chosen = single(form, "visibility");
    if (chosen === null || !AUDIENCES.has(chosen)) return fail(400, { error: messageOf("profile.invalid") });
    const saved = await services().accounts.setVisibility(member.token, chosen as Visibility, locals.deadline);
    if (!saved.ok) return fail(ERROR_CODES[saved.code].status, { error: shown(saved, cookies) });
    // The form sends the opt-ins only when it showed them; unchecked boxes send nothing, so `lists` marks them shown.
    if (form.has("lists")) {
      const lists = await services().accounts.setPreferences(
        member.token,
        { publicFollows: form.has("publicFollows"), publicFriends: form.has("publicFriends") },
        locals.deadline,
      );
      if (!lists.ok) return fail(ERROR_CODES[lists.code].status, { error: shown(lists, cookies) });
    }
    return { saved: saved.visibility, unmoved: saved.unmoved ?? 0 };
  },
};
