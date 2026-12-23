// Who is asking: the gate's session read. The session cookie holds backend's token, and backend says whose it is; a page
// read may reuse that answer for SESSION_FRESH_MS (session-cache.ts), anything else asks backend. A token backend no
// longer knows is cleared here, except by a request that only asks.
import type { RequestEvent } from "@sveltejs/kit";
import type { EmailStatus, LegalVersions } from "../accounts/index.ts";
import { services } from "../compose.ts";
import { cookieValue, dropCookie, putSessionCookie, sessionCookieLine } from "./cookies.ts";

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

type Asking = Pick<RequestEvent, "request" | "cookies" | "locals">;

/**
 * The member this request's session cookie belongs to, or undefined; throws when backend cannot say. `checks`: the
 * request only asks whether they are signed in (RoutePolicy `sessionCheck`), so no kept answer will do, and it neither
 * renews the session nor touches the cookie. A cookie renewed or removed here is kept on `locals` too, for an answer no route
 * gives (hooks.server.ts).
 */
export async function memberOf(
  { request, cookies, locals }: Asking,
  deadline: AbortSignal,
  checks = false,
): Promise<Member | undefined> {
  const token = cookieValue(request.headers.get("cookie"), "session");
  if (token === null) return undefined;
  const { accounts, sessions } = services();
  const kept = reads(request) && !checks ? sessions.fresh(token) : undefined;
  const nonce = cookieValue(request.headers.get("cookie"), "nonce");
  const found = kept ?? (await accounts.memberOf(token, deadline, !checks, nonce));
  if (found === null) {
    sessions.forget(token);
    // This answer may arrive after another tab has signed in: it would remove that sign-in's cookie, of the same name.
    if (checks) return undefined;
    dropCookie(cookies, "session");
    locals.sessionCookie = sessionCookieLine(cookies, null);
    return undefined;
  }
  // The cookie ends when the session does. Backend moves its end forward while it is used (at most once a day), so
  // the cookie is sent again whenever that end moves; setting it only at sign-in would sign an active member out.
  if (kept === undefined && !checks) {
    if (!reads(request)) sessions.forget(token);
    if (!reads(request) || sessions.keep(token, found)) {
      const expires = new Date(found.expiresAt);
      putSessionCookie(cookies, token, expires);
      locals.sessionCookie = sessionCookieLine(cookies, { token, expires });
    }
  }
  return { did: found.did, token, email: found.email, legal: found.legal };
}

/** After a form post: the session may have changed (sign-out, terms, email), so the next page read asks backend. */
export function forgetSession(request: Request): void {
  if (reads(request)) return;
  const token = cookieValue(request.headers.get("cookie"), "session");
  if (token !== null) services().sessions.forget(token);
}
