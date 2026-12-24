// Who is asking: the gate's session read. The session cookie holds backend's token, and backend says whose it is; a page
// read may reuse that answer for SESSION_FRESH_MS (session-cache.ts), anything else asks backend. A token backend no
// longer knows signs nobody in. No answer here touches the cookie: it may come after another tab has signed in, and
// would put this session over that one's, or remove it. The next sign-in replaces the cookie of a session that is over.
import type { RequestEvent } from "@sveltejs/kit";
import type { EmailStatus, LegalVersions } from "../accounts/index.ts";
import { services } from "../compose.ts";
import { cookieValue, nonceOf } from "./cookies.ts";

/** A signed-in member: their DID, the token every call for them carries, whether their email is confirmed, and the
 * legal versions they last agreed to. */
export type Member = {
  readonly did: string;
  readonly token: string;
  readonly email: EmailStatus;
  readonly legal: LegalVersions | null;
};

/** Only a page read may reuse a kept answer; a form post may change the session, so it asks and the next read does too. */
const reads = (request: Request): boolean => request.method === "GET" || request.method === "HEAD";

/** A new session that was made for another browser, or for this one before it signed out; it is over. */
export const UNFINISHED = "unfinished";

type Asking = Pick<RequestEvent, "request">;

/**
 * The member this request's session cookie belongs to, undefined for nobody, or `UNFINISHED`; throws when backend cannot
 * say. `checks`: the request only asks whether they are signed in (RoutePolicy `sessionCheck`), so no kept answer will
 * do, and it does not renew the session. Any other question does: backend moves the session's end, with nothing for the
 * browser to keep.
 */
export async function memberOf(
  { request }: Asking,
  deadline: AbortSignal,
  checks = false,
): Promise<Member | typeof UNFINISHED | undefined> {
  const token = cookieValue(request.headers.get("cookie"), "session");
  if (token === null) return undefined;
  const { accounts, sessions } = services();
  const kept = reads(request) && !checks ? sessions.fresh(token) : undefined;
  const found = kept ?? (await accounts.memberOf(token, nonceOf(request), deadline, !checks));
  if (found === null || found === UNFINISHED) {
    sessions.forget(token);
    return found ?? undefined;
  }
  if (kept === undefined && !checks) {
    if (reads(request)) sessions.keep(token, found);
    else sessions.forget(token);
  }
  return { did: found.did, token, email: found.email, legal: found.legal };
}

/** After a form post: the session may have changed (sign-out, terms, email), so the next page read asks backend. */
export function forgetSession(request: Request): void {
  if (reads(request)) return;
  const token = cookieValue(request.headers.get("cookie"), "session");
  if (token !== null) services().sessions.forget(token);
}
