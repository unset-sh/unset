// GET /explore[?q=][&page=]: people on unset, drawn on the server, so the page works with no script. With no query it
// lists the latest profile edits, a page at a time, and its first page also shows the newest members. Anyone may
// browse it, signed in or not.
import { pageOf, queryOf, searchPeople } from "#lib/server/search.ts";
import type { PageServerLoad } from "./$types";

/** How many of the newest members the first page shows. */
const NEW_MEMBERS = 6;

export const load: PageServerLoad = async ({ url, locals, cookies }) => {
  const query = queryOf(url);
  const page = pageOf(url);
  const signedIn = locals.member !== undefined;
  const front = query === null && page === 1;
  const [found, joined] = await Promise.all([
    searchPeople(locals.member, locals.deadline, cookies, query, page),
    front ? searchPeople(locals.member, locals.deadline, cookies, null, 1, "joined") : undefined,
  ]);
  const newMembers = joined === undefined ? undefined : joined.ok ? joined.results.slice(0, NEW_MEMBERS) : null;
  return found.ok
    ? { query: query ?? "", page, next: found.next, people: found.results, signedIn, newMembers }
    : { query: query ?? "", page, next: null, people: null, signedIn, newMembers };
};
