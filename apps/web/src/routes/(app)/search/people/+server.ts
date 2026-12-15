// GET /search/people[?q=]: the palette's live people suggestions, as JSON, from unset's own index (never the web). A
// query that is too long is 400; a search that cannot be had answers its catalog code, which the palette shows.
import { json } from "@sveltejs/kit";
import { ERROR_CODES } from "#lib/errors/index.ts";
import { queryOf, searchPeople } from "#lib/server/search.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ url, locals, cookies }) => {
  const query = queryOf(url);
  if (query === null) return json({ error: "http.bad_request" }, { status: 400 });
  // The policy requires a session, so the gate answered a visitor already; this stays closed if that changes.
  if (locals.member === undefined) return json({ error: "login.session_ended" }, { status: 401 });
  const found = await searchPeople(locals.member, locals.deadline, cookies, query);
  if (!found.ok) return json({ error: found.code }, { status: ERROR_CODES[found.code].status });
  return json({ results: found.results }, { headers: { "cache-control": "private, no-store" } });
};
