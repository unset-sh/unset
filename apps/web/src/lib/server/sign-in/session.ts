// Who is asking: the gate's session read. The
// session cookie holds backend's token, and backend says whose it is on every read; a token it no longer knows is
// cleared here.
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

/** The member this request's session cookie belongs to, or undefined; throws when backend cannot say. */
export async function memberOf(request: Request, cookies: Cookies, deadline: AbortSignal): Promise<Member | undefined> {
  const token = cookieValue(request.headers.get("cookie"), "session");
  if (token === null) return undefined;
  const found = await services().accounts.memberOf(token, deadline);
  if (found === null) {
    dropCookie(cookies, "session");
    return undefined;
  }
  // The cookie ends when the session does. Backend moves its end forward while it is used, so setting the cookie
  // only at sign-in would sign an active member out (no absolute cap). Each read follows the API's
  // current expiry; backend's answer still decides.
  putSessionCookie(cookies, token, new Date(found.expiresAt));
  return { did: found.did, token, email: found.email, legal: found.legal };
}
