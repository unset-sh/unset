// POST /logout. This
// browser's open sign-ins end, then its session; other browsers keep theirs, and backend ends the grant with the last one.
// A failure is a retryable 503 and the cookie stays, so the retry finds it.
import { error, redirect } from "@sveltejs/kit";
import { AppError, ERROR_CODES } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { cookieValue, dropCookie, NONCE } from "#lib/server/sign-in/cookies.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ request, cookies, locals, setHeaders }) => {
  const [token, nonce] = (["session", "nonce"] as const).map((cookie) =>
    cookieValue(request.headers.get("cookie"), cookie),
  );
  const { accounts } = services();
  // Thrown as an HttpError (the catalog code as message, the code's status): retryable, never a 500.
  const failed = (cause: unknown) => {
    if (cause instanceof AppError) return { ok: false as const, code: cause.code };
    throw cause;
  };
  if (nonce != null && NONCE.test(nonce)) {
    const refused = await accounts.endSignIns(nonce, locals.deadline, token ?? undefined).catch(failed);
    if (refused !== undefined) error(ERROR_CODES[refused.code].status, { message: refused.code });
  }
  if (token != null) {
    const ended = await accounts.signOut(token, locals.deadline).catch(failed);
    if (typeof ended === "object") error(ERROR_CODES[ended.code].status, { message: ended.code });
    services().log.info("auth.logout_this_browser", {});
  }
  // Once the session is gone, the browser is told to clear this origin's cache and storage too (Clear-Site-Data).
  setHeaders({ "clear-site-data": '"cache", "storage"' });
  dropCookie(cookies, "session");
  dropCookie(cookies, "nonce");
  dropCookie(cookies, "target");
  redirect(303, "/signed-out");
};
