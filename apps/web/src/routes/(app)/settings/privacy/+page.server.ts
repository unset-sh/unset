// GET and POST /settings/privacy: who sees the member's profile, whether their follows and friends have public copies,
// and whether search engines and AI search may show it. Backend keeps who sees it on the member's main page
// (sh.unset.actor.page/self) and with the authorizer, the two opt-ins in their preferences in their private space, and
// the Search and AI choices in its own database (PUT /me/discoverability). Two forms, two named actions; a session that
// has ended sends the member to sign in again. The opt-ins are read apart: a sign-in from before the private space was
// granted, or backend failing to answer for them, still leaves the audience usable.
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { parseSearchForm } from "#lib/profile/search-choices.ts";
import type { Refusal, SearchChoices, Visibility } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { config } from "#lib/server/runtime.ts";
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
  const [read, search, preferences] = await Promise.all([
    services().accounts.visibility(member.token, locals.deadline),
    services().accounts.searchChoices(member.token, locals.deadline),
    services()
      .accounts.preferences(member.token, locals.deadline)
      .catch(() => null),
  ]);
  const lists =
    preferences?.ok === true
      ? { publicFollows: preferences.preferences.publicFollows, publicFriends: preferences.preferences.publicFriends }
      : null;
  const listsError =
    preferences === null ? messageOf("privacy.unavailable") : preferences.ok ? null : shown(preferences, cookies);
  // Search and AI listing off for the whole site (staging): the choices are kept and do nothing yet, and the page says so.
  const siteListed = config.SEARCH_LISTING === "on";
  return {
    // Older values read as what they now mean: `owner-only` is only-me, and nobody new is offered `signed-in`.
    visibility: read.ok ? (read.visibility === "owner-only" ? "only-me" : read.visibility) : null,
    lists,
    listsError,
    error: read.ok ? null : shown(read, cookies),
    search: search.ok ? search.choices : null,
    searchError: search.ok ? null : shown(search, cookies),
    siteListed,
  };
};

export const actions: Actions = {
  visibility: async ({ request, locals, cookies }) => {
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

  search: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const parsed = parseSearchForm(await request.formData());
    if (parsed === null) return fail(400, { searchError: messageOf("profile.invalid"), searchField: null });
    const choices: SearchChoices = {
      searchEngines: parsed.searchEngines,
      aiSearch: parsed.aiSearch,
      ...(parsed.title === "" ? {} : { title: parsed.title }),
      ...(parsed.description === "" ? {} : { description: parsed.description }),
    };
    const saved = await services().accounts.setSearchChoices(member.token, choices, locals.deadline);
    if (!saved.ok) {
      const field = saved.field === "title" || saved.field === "description" ? saved.field : null;
      // The texts as typed come back, so a refused one can be corrected without retyping the other.
      return fail(ERROR_CODES[saved.code].status, {
        searchError: shown(saved, cookies),
        searchField: field,
        searchValues: parsed,
      });
    }
    return { searchSaved: saved.choices };
  },
};
