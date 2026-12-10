// GET /explore[?q=][&page=]: people on unset, drawn on the server, so the page works with no script. With no query it
// lists the latest profile edits, a page at a time. Anyone may browse it, signed in or not.
import { messageOf } from "#lib/errors/index.ts";
import { pageOf, queryOf, searchPeople } from "#lib/server/search.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ url, locals, cookies }) => {
  const query = queryOf(url);
  const page = pageOf(url);
  const signedIn = locals.member !== undefined;
  const found = await searchPeople(locals.member, locals.deadline, cookies, query, page);
  return found.ok
    ? { query: query ?? "", page, next: found.next, people: found.results, error: null, signedIn }
    : { query: query ?? "", page, next: null, people: [], error: messageOf(found.code), signedIn };
};
