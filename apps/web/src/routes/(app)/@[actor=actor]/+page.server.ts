// GET /@<actor>: the public profile from the AT Protocol identity resolver and the account's profile record. The API
// says whether the page may be indexed (a public page whose member let search engines list it) and carries the
// member's search title and description once they opted in; the site's SEARCH_LISTING still has the last word
// (#lib/server/seo.ts `isSearchVisible`, hooks.server.ts).
import { error, redirect } from "@sveltejs/kit";
import { services } from "#lib/server/compose.ts";
import { config } from "#lib/server/runtime.ts";
import { publicPageSeo } from "#lib/server/seo.ts";
import type { PageServerLoad } from "./$types";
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
  locals.searchVisible = indexable;
  return {
    profile: read.profile,
    name,
    cards: read.cards,
    restricted: read.restricted === true,
    signedIn: locals.member !== undefined,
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
