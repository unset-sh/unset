// GET /@<actor>: the public profile from the AT Protocol identity resolver and the account's profile record.
import { error, redirect } from "@sveltejs/kit";
import { services } from "#lib/server/compose.ts";
import { renderPublicMarkdown } from "#lib/server/markdown-html.ts";
import { config } from "#lib/server/runtime.ts";
import { publicPageSeo } from "#lib/server/seo.ts";
import type { PageServerLoad } from "./$types";
import { profileName, profilePath } from "./path.ts";

const FALLBACK_DESCRIPTION = "A profile on unset.";

export const load: PageServerLoad = async ({ params, url, setHeaders, locals }) => {
  const actor = params.actor;
  if (actor === undefined || actor === "") error(404, "http.not_found");
  const read = await services().accounts.publicProfile(actor, locals.deadline);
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
  return {
    profile: read.profile,
    name,
    documents: read.documents.map((document) => renderPublicMarkdown(document.text)),
    seo: publicPageSeo(
      {
        path,
        title: name,
        description: read.profile.description?.trim() || FALLBACK_DESCRIPTION,
        searchVisible: false,
        type: "profile",
      },
      config,
    ),
  };
};
