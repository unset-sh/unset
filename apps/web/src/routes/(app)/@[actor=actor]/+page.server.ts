// GET /@<actor>: the public profile from the AT Protocol identity resolver and the account's profile record. The API
// says whether the page may be indexed (a public page whose member let search engines list it) and carries the
// member's search title and description once they opted in; the site's SEARCH_LISTING still has the last word
// (#lib/server/seo.ts `isSearchVisible`, hooks.server.ts).
import { error, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import { services } from "#lib/server/compose.ts";
import { config } from "#lib/server/runtime.ts";
import { publicPageSeo } from "#lib/server/seo.ts";
import type { Actions, PageServerLoad } from "./$types";
import { profileName, profilePath } from "#lib/profile/path.ts";

const FALLBACK_DESCRIPTION = "A profile on unset.";

export const load: PageServerLoad = async ({ params, url, setHeaders, locals }) => {
  const actor = params.actor;
  if (actor === undefined || actor === "") error(404, "http.not_found");
  const read = await services().accounts.publicProfile(actor, locals.deadline, locals.member?.token);
  if (!read.ok) {
    if (read.code === "http.not_found") {
      setHeaders({ "cache-control": "no-cache" });
      error(404, "http.not_found");
    }
    error(503, "service.unavailable");
  }
  const path = profilePath(read.profile);
  if (url.pathname !== path) redirect(301, path);
  const name = profileName(read.profile);
  const indexable = read.restricted !== true && read.search.indexable;
  // The viewer's follow and friendship with this member, for the header's actions; none signed out or on their own.
  const member = locals.member;
  const relations =
    member === undefined || member.did === read.profile.did
      ? null
      : // No answer leaves the actions out, never the page.
        await services()
          .accounts.relationship(member.token, read.profile.did, locals.deadline)
          .catch(() => null);
  locals.searchVisible = indexable;
  return {
    profile: read.profile,
    name,
    cards: read.cards,
    restricted: read.restricted === true,
    signedIn: locals.member !== undefined,
    relations: relations?.ok ? { follow: relations.follow, friend: relations.friend } : null,
    seo: publicPageSeo(
      {
        path,
        title: read.search.title ?? name,
        description: read.search.description ?? (read.profile.description?.trim() || FALLBACK_DESCRIPTION),
        searchVisible: indexable,
        type: "profile",
      },
      config,
    ),
  };
};

/** Asks this member to accept a follow or a friendship, or withdraws or ends it; the page shows the new state. */
async function relate({ request, locals, cookies, params }: Parameters<Actions[string]>[0], kind: "follow" | "friend") {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const form = await request.formData();
  const did = form.get("did");
  if (typeof did !== "string" || !did.startsWith("did:")) return fail(400, { error: messageOf("http.bad_request") });
  const done = await services().accounts.relate(member.token, did, kind, form.get("ask") === "1", locals.deadline);
  if (!done.ok) {
    if (done.sessionEnded) {
      dropCookie(cookies, "session");
      redirect(303, withErrorParam("/login", done.code));
    }
    return fail(ERROR_CODES[done.code].status, { error: messageOf(done.code), kind });
  }
  return { kind, state: done.state, actor: params.actor };
}

export const actions: Actions = {
  follow: (event) => relate(event, "follow"),
  friend: (event) => relate(event, "friend"),
};
