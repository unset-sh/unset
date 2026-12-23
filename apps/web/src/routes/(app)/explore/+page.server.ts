// GET /explore[?q=][&page=]: people on unset, drawn on the server, so the page works with no script. With no query it
// lists the latest profile edits, a page at a time, and its first page also shows the newest members and the newest
// communities anyone can find. Anyone may browse it, signed in or not.
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { pageOf, personOf, queryOf, searchPeople } from "#lib/server/search.ts";
import type { PageServerLoad } from "./$types";

/** How many of the newest members, and of the newest communities, the first page shows. */
const NEW_MEMBERS = 6;
const COMMUNITIES = 6;

export const load: PageServerLoad = async ({ url, locals, cookies }) => {
  const query = queryOf(url);
  const page = pageOf(url);
  const signedIn = locals.member !== undefined;
  const front = query === null && page === 1;
  const [found, joined, listed] = await Promise.all([
    searchPeople(locals.member, locals.deadline, cookies, query, page),
    front ? searchPeople(locals.member, locals.deadline, cookies, null, 1, "joined") : undefined,
    front
      ? services()
          .accounts.listedCommunities(locals.deadline)
          .catch(() => null)
      : undefined,
  ]);
  const newMembers =
    joined === undefined ? undefined : joined.ok ? joined.results.slice(0, NEW_MEMBERS).map(personOf) : null;
  const communities =
    listed === undefined
      ? undefined
      : listed?.ok === true
        ? listed.communities
            .slice(0, COMMUNITIES)
            .map((each) => only(each, "did", "handle", "displayName", "description"))
        : null;
  const sections = { signedIn, newMembers, communities };
  return found.ok
    ? { query: query ?? "", page, next: found.next, people: found.results.map(personOf), ...sections }
    : { query: query ?? "", page, next: null, people: null, ...sections };
};
