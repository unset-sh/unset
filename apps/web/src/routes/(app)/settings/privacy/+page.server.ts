// GET and POST /settings/privacy: who sees the member's profile, and whether search engines and AI search may show it.
// Backend keeps who sees it on the member's main page (sh.unset.actor.page/self) and with the authorizer, and the
// Search and AI choices in its own database (PUT /me/discoverability). Two forms, two named actions; a session that has
// ended sends the member to sign in again.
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

const LEVELS: ReadonlySet<string> = new Set<Visibility>(["public", "signed-in", "owner-only"]);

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
  const [read, search] = await Promise.all([
    services().accounts.visibility(member.token, locals.deadline),
    services().accounts.searchChoices(member.token, locals.deadline),
  ]);
  // Search and AI listing off for the whole site (staging): the choices are kept and do nothing yet, and the page says so.
  const siteListed = config.SEARCH_LISTING === "on";
  return {
    visibility: read.ok ? read.visibility : null,
    error: read.ok ? null : shown(read, cookies),
    search: search.ok ? search.choices : null,
    searchError: search.ok ? null : shown(search, cookies),
    siteListed,
  };
};

export const actions: Actions = {
  visibility: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const chosen = single(await request.formData(), "visibility");
    if (chosen === null || !LEVELS.has(chosen)) return fail(400, { error: messageOf("profile.invalid") });
    const saved = await services().accounts.setVisibility(member.token, chosen as Visibility, locals.deadline);
    if (!saved.ok) return fail(ERROR_CODES[saved.code].status, { error: shown(saved, cookies) });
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
