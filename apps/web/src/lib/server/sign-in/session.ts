// Who is asking: the gate's session read. The session cookie holds backend's token, and backend says whose it is; a page
// read may reuse that answer for SESSION_FRESH_MS (session-cache.ts), anything else asks backend. A token backend no
// longer knows is cleared here.
import type { Cookies } from "@sveltejs/kit";
import type { EmailStatus, LegalVersions } from "../accounts/index.ts";
import { services } from "../compose.ts";
import { cookieValue, dropCookie, putSessionCookie } from "./cookies.ts";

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

/** The member this request's session cookie belongs to, or undefined; throws when backend cannot say. */
export async function memberOf(request: Request, cookies: Cookies, deadline: AbortSignal): Promise<Member | undefined> {
  const token = cookieValue(request.headers.get("cookie"), "session");
  if (token === null) return undefined;
  const { accounts, sessions } = services();
  const kept = reads(request) ? sessions.fresh(token) : undefined;
  const found = kept ?? (await accounts.memberOf(token, deadline));
  if (found === null) {
    sessions.forget(token);
    dropCookie(cookies, "session");
    return undefined;
  }
  // The cookie ends when the session does. Backend moves its end forward while it is used (at most once a day), so
  // the cookie is sent again whenever that end moves; setting it only at sign-in would sign an active member out.
  if (kept === undefined) {
    if (reads(request)) {
      if (sessions.keep(token, found)) putSessionCookie(cookies, token, new Date(found.expiresAt));
    } else {
      sessions.forget(token);
      putSessionCookie(cookies, token, new Date(found.expiresAt));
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
