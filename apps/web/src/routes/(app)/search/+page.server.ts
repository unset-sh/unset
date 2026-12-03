// GET /search?q=: web results for a member, drawn on the server, so the page works with no script.
import { messageOf } from "#lib/errors/index.ts";
import { queryOf, searchWeb } from "#lib/server/search.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ url, locals, cookies }) => {
  const query = queryOf(url);
  // The policy requires a session, so the gate sent a visitor to sign in already.
  if (query === null || locals.member === undefined) return { query: "", results: null, error: null };
  const found = await searchWeb(locals.member, locals.deadline, cookies, query);
  return found.ok
    ? { query, results: found.results, error: null }
    : { query, results: null, error: messageOf(found.code) };
};
