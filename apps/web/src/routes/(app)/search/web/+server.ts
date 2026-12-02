// GET /search/web?q=: the palette's live web results, as JSON. A query that is missing or too long is 400; a search
// that cannot be had answers its catalog code, which the palette shows as its message.
import { json } from "@sveltejs/kit";
import { ERROR_CODES } from "#lib/errors/index.ts";
import { queryOf, searchWeb } from "#lib/server/search.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ url, locals, cookies }) => {
  const query = queryOf(url);
  if (query === null) return json({ error: "http.bad_request" }, { status: 400 });
  // The policy requires a session, so the gate sent a visitor to sign in already; this stays closed if that changes.
  if (locals.member === undefined) return json({ error: "login.session_ended" }, { status: 401 });
  const found = await searchWeb(locals.member, locals.deadline, cookies, query);
  if (!found.ok) return json({ error: found.code }, { status: ERROR_CODES[found.code].status });
  return json({ results: found.results }, { headers: { "cache-control": "private, no-store" } });
};
