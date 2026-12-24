// GET and POST /connect: an agent asks the member for access (docs/agents.md). The query is the authorization server's
// signed request. A visitor signs in first, and the request waits in a cookie. The answer returns the browser to the
// agent with a meta refresh, as Chromium applies `form-action 'self'` to a form's redirects (see routes/login/continue).
import { error, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { hostOf, returnAddress, returnPlace, scopeSentence } from "#lib/agents/request.ts";
import { services } from "#lib/server/compose.ts";
import { cookieValue, decodeTarget, dropCookie, encodeTarget, putCookie } from "#lib/server/sign-in/cookies.ts";
import type { Actions, PageServerLoad } from "./$types";

const MAX_QUERY = 8192;
const MAX_STORED = 2800;

export const load: PageServerLoad = async ({ url, locals, cookies, request, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store", vary: "Cookie" });
  const stored = cookieValue(request.headers.get("cookie"), "agent");
  // The form's address is the signed request with the member it was drawn for after it, which is not part of the request.
  const asked = url.search.slice(1).replace(/&member=[^&]*$/, "");
  const query = asked !== "" ? asked : stored === null ? "" : decodeTarget(stored);
  if (query === "" || query.length > MAX_QUERY) error(400, "agents.expired");
  if (locals.member === undefined) {
    if (query.length > MAX_STORED) error(400, "agents.expired");
    putCookie(cookies, "agent", encodeTarget(query));
    putCookie(cookies, "next", "/connect");
    redirect(303, "/login");
  }
  const found = await services().accounts.agentRequest(locals.member.token, locals.deadline, query);
  if (!found.ok) error(ERROR_CODES[found.code].status, found.code);
  const { client, scopes, returnTo } = found.request;
  const returnsTo = returnPlace(returnTo);
  if (returnsTo === null) error(400, "agents.expired");
  return {
    query,
    name: client.name ?? null,
    host: hostOf(client.id),
    returnsTo,
    abilities: scopes.map(scopeSentence),
  };
};

export const actions = {
  default: async ({ request, locals, cookies }) => {
    if (locals.member === undefined) redirect(303, "/login");
    const form = await request.formData();
    const query = form.get("oauth_query");
    const answer = form.get("answer");
    if (
      typeof query !== "string" ||
      query === "" ||
      query.length > MAX_QUERY ||
      (answer !== "allow" && answer !== "refuse")
    ) {
      return fail(400, { error: messageOf("http.bad_request") });
    }
    // Before anything is allowed: the authorization server checks the signature of this same text, and reads the same address.
    const [back, ...others] = new URLSearchParams(query).getAll("redirect_uri");
    if (back === undefined || others.length > 0 || returnAddress(back) === null)
      return fail(ERROR_CODES["agents.expired"].status, { error: messageOf("agents.expired") });
    const result = await services().accounts.agentConsent(
      locals.member.token,
      locals.deadline,
      query,
      answer === "allow",
    );
    if (!result.ok) return fail(ERROR_CODES[result.code].status, { error: messageOf(result.code) });
    dropCookie(cookies, "agent");
    const target = returnAddress(result.url);
    if (target === null) return fail(503, { error: messageOf("agents.unavailable") });
    return { allowed: answer === "allow", target, host: returnPlace(target) };
  },
} satisfies Actions;
