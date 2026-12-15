// Signing in. POST /login keeps a nonce in this browser's cookie and asks backend to start the authorization; the URL
// waits for /login/continue in a Strict cookie. The callback sends the nonce back and backend refuses another
// browser's. No grant is held here.
import { type Cookies, error, redirect } from "@sveltejs/kit";
import { isDev } from "@unset-sh/server-kit";
import { AppError, ERROR_CODES, type ErrorCode, withErrorParam } from "../../errors/index.ts";
import type { Accounts } from "../accounts/index.ts";
import { services } from "../compose.ts";
import { config } from "../runtime.ts";
import {
  cookieValue,
  decodeTarget,
  dropCookie,
  encodeTarget,
  NONCE,
  newNonce,
  putCookie,
  putSessionCookie,
  SITE_PATH,
  safeTarget,
} from "./cookies.ts";
import { typedHandle } from "./handle.ts";
import type { Member } from "./session.ts";

/** The longest callback query backend takes (its CallbackBody). */
const MAX_QUERY = 4096;

/** Back to the sign-in form with `code`. Throws SvelteKit's 303 (cookies already set go with it). */
export function back(code: ErrorCode): never {
  redirect(303, withErrorParam("/login", code));
}

/** The one value of `name`, or null when it is missing, repeated or a file. */
export function single(form: FormData, name: string): string | null {
  const values = form.getAll(name);
  return values.length === 1 && typeof values[0] === "string" ? values[0] : null;
}

/** The authorization URL as a link this site may send a browser to; plain http only on a dev stack. */
const allowed = (text: string): string | null => safeTarget(text, isDev(config));

/** POST /login after the gate: the handle, the nonce, the authorization, then the two cookies. Always throws a 303. */
export async function startSignIn(request: Request, cookies: Cookies, deadline: AbortSignal): Promise<never> {
  const form = await request.formData();
  const handle = typedHandle(single(form, "handle") ?? "");
  if (handle === null) back("login.handle_invalid");
  const nonce = newNonce();
  return go(await services().accounts.startSignIn(handle, nonce, deadline), nonce, cookies);
}

/** POST /login/create: as startSignIn, at the sign-up server's account creation page. Always throws a 303. */
export async function startSignUp(cookies: Cookies, deadline: AbortSignal): Promise<never> {
  const nonce = newNonce();
  return go(await services().accounts.startSignUp(nonce, deadline), nonce, cookies);
}

/**
 * POST /login/again: a fresh authorization for the signed-in member's own DID, for a sign-in from before a permission
 * unset now asks for. The session ends only once the authorization has started, so a refusal leaves the member signed
 * in; `next` brings them back to the page they were on. Always throws (a 303, or the sign-out's retryable status).
 */
export async function startSignInAgain(
  member: Member,
  next: string | null,
  cookies: Cookies,
  deadline: AbortSignal,
): Promise<never> {
  const { accounts } = services();
  const nonce = newNonce();
  const started = await accounts.startSignIn(member.did, nonce, deadline);
  if (!started.ok) back(started.code);
  const ended = await accounts.signOut(member.token, deadline);
  if (typeof ended === "object") error(ERROR_CODES[ended.code].status, { message: ended.code });
  dropCookie(cookies, "session");
  if (next !== null && SITE_PATH.test(next)) putCookie(cookies, "next", next);
  return go(started, nonce, cookies);
}

function go(started: Awaited<ReturnType<Accounts["startSignIn"]>>, nonce: string, cookies: Cookies): never {
  if (!started.ok) back(started.code);
  const target = allowed(started.url);
  if (target === null) {
    services().log.warn("oauth.authorize_failed", { kind: "insecure_target" });
    back("login.failed");
  }
  putCookie(cookies, "nonce", nonce);
  putCookie(cookies, "target", encodeTarget(target));
  redirect(303, "/login/continue");
}

/** The target this browser's POST stored, if it is still a link this site may send it to. */
export function storedTarget(request: Request): string | null {
  const encoded = cookieValue(request.headers.get("cookie"), "target");
  return encoded === null ? null : allowed(decodeTarget(encoded));
}

/**
 * GET /auth/callback: the query and this browser's nonce go to backend for a session token or a refusal. Without a
 * nonce backend is not asked. A refusal returns to the form with its code, keeping the nonce only for `state_mismatch`.
 * Always throws a 303.
 */
export async function completeSignIn(
  request: Request,
  cookies: Cookies,
  peer: string | undefined,
  deadline: AbortSignal,
): Promise<never> {
  const { accounts, log, signInAddress } = services();
  const query = new URL(request.url).search.slice(1);
  const nonce = cookieValue(request.headers.get("cookie"), "nonce");
  if (nonce === null || !NONCE.test(nonce)) back("login.state_mismatch");
  if (query === "" || query.length > MAX_QUERY) {
    dropCookie(cookies, "nonce");
    back("login.expired");
  }
  const completed = await accounts
    .completeSignIn(
      query,
      nonce,
      { userAgent: request.headers.get("user-agent"), address: signInAddress(request.headers, peer) },
      deadline,
    )
    .catch((cause: unknown) => {
      // Kit handles endpoint errors inside resolve; use its HttpError, as logout does, to retain the known status.
      if (cause instanceof AppError) error(cause.status, { message: cause.code });
      throw cause;
    });
  if (!completed.ok) {
    if (completed.code !== "login.state_mismatch") dropCookie(cookies, "nonce");
    log.info("auth.login_denied", { code: completed.code });
    back(completed.code);
  }
  // A session this browser held before ends now: one browser, one session. Best effort, so a failure here never costs
  // the member the sign-in; backend's expiry ends it otherwise.
  const replaced = cookieValue(request.headers.get("cookie"), "session");
  if (replaced !== null && replaced !== completed.token) {
    await accounts.signOut(replaced, deadline).catch(() => log.warn("auth.replaced_session_kept", {}));
  }
  dropCookie(cookies, "nonce");
  dropCookie(cookies, "target");
  putSessionCookie(cookies, completed.token, new Date(completed.expiresAt));
  log.info("auth.login_succeeded", {});
  // Sent to sign in from the chat hop: back to it, with the door's value (routes/chat/sign-in).
  const chat = cookieValue(request.headers.get("cookie"), "chat");
  dropCookie(cookies, "chat");
  redirect(303, chat === null ? "/setup/continue" : `/chat/sign-in?${new URLSearchParams({ state: chat })}`);
}
