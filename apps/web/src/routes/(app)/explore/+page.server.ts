// GET /explore[?q=]: people on Unset, drawn on the server, so the page works with no script. With no query it lists the
// latest profile edits.
import { messageOf } from "#lib/errors/index.ts";
import { queryOf, searchPeople } from "#lib/server/search.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ url, locals, cookies }) => {
  const query = queryOf(url);
  // The policy requires a session, so the gate sent a visitor to sign in already.
  if (locals.member === undefined) return { query: "", people: [], error: null };
  const found = await searchPeople(locals.member, locals.deadline, cookies, query);
  return found.ok
    ? { query: query ?? "", people: found.results, error: null }
    : { query: query ?? "", people: [], error: messageOf(found.code) };
};
