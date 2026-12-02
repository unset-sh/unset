// Web search for a member (routes/(app)/search): the query as the API takes it, and its results or the catalog code
// that says why not. The query is never logged; the gate's log line names the route, not the URL.
import type { Cookies } from "@sveltejs/kit";
import { redirect } from "@sveltejs/kit";
import { AppError, type ErrorCode, withErrorParam } from "#lib/errors/index.ts";
import type { WebResult } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";

/** The API's longest query, in characters. */
const MAX_QUERY = 256;

/** `?q=` trimmed, or null when it is missing, empty or longer than the API takes. */
export function queryOf(url: URL): string | null {
  const query = url.searchParams.get("q")?.trim() ?? "";
  return query.length > 0 && query.length <= MAX_QUERY ? query : null;
}

/** The results for `query`; a session the API says is gone signs the member out to /login. */
export async function searchWeb(
  member: Member,
  deadline: AbortSignal,
  cookies: Cookies,
  query: string,
): Promise<{ ok: true; results: WebResult[] } | { ok: false; code: ErrorCode }> {
  const found = await services()
    .accounts.searchWeb(member.token, deadline, query)
    .catch((cause: unknown) => {
      if (cause instanceof AppError && cause.code === "service.unavailable") return null;
      throw cause;
    });
  if (found === null) return { ok: false, code: "search.unavailable" };
  if (found.ok) return found;
  if (found.sessionEnded) {
    dropCookie(cookies, "session");
    redirect(303, withErrorParam("/login", found.code));
  }
  return { ok: false, code: found.code };
}
