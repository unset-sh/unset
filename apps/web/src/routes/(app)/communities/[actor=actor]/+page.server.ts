// GET /communities/<actor>: a community on unset's group host, as anyone who is not a member sees it.
import { error, redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { services } from "#lib/server/compose.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ params, url, locals, setHeaders }) => {
  const read = await services().accounts.community(params.actor, locals.deadline);
  if (!read.ok) {
    setHeaders({ "cache-control": "no-cache" });
    error(read.code === "http.not_found" ? 404 : 503, read.code);
  }
  const path = resolve("/(app)/communities/[actor=actor]", { actor: read.community.handle });
  if (url.pathname !== path) redirect(301, path);
  return { community: read.community };
};
