// Signing in. GET /login gives this browser a nonce, which each start sends to backend with what it asks for; the
// authorization URL waits for /login/continue in a Strict cookie. The callback sends the nonce back, and backend refuses
// another browser's, which ends that sign-in, and any but the last one this one started. No grant is held here.
import { type Cookies, error, redirect } from "@sveltejs/kit";
import { isDev } from "@unset-sh/server-kit";
import { AppError, type ErrorCode, withErrorParam } from "../../errors/index.ts";
import type { Refusal } from "../accounts/index.ts";
import type { Accounts } from "../backend/accounts.ts";
import { services } from "../compose.ts";
import { config } from "../runtime.ts";
import {
  cookieValue,
  decodeTarget,
  dropCookie,
  encodeTarget,
  newNonce,
  nonceOf,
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

/** This browser's nonce, or a new one, which `giveNonce` then gives it. */
const browserNonce = (request: Request): string => nonceOf(request) ?? newNonce();

/**
 * Gives a browser that has none `nonce`. The one it has is never set again: such an answer could land after another
 * nonce had taken its place, or none, and a session made for the earlier one would count again. So each nonce lands once
 * at most, before anything is made with it.
 */
function giveNonce(request: Request, cookies: Cookies, nonce: string): void {
  if (nonceOf(request) === null) putCookie(cookies, "nonce", nonce);
}

/**
 * The nonce a form was sent with. Two first visits at once are given two, and the browser keeps the last: a form that
 * brings none, or a start that put its own back, could make two browsers of one. So neither happens here.
 */
const formNonce = (request: Request): string => nonceOf(request) ?? back("login.expired");

/** GET /login: the nonce is there before a form is sent, so two tabs that start at once start as one browser. */
export const keepNonce = (request: Request, cookies: Cookies): void => giveNonce(request, cookies, newNonce());

/** The authorization URL as a link this site may send a browser to; plain http only on a dev stack. */
const allowed = (text: string): string | null => safeTarget(text, isDev(config));

/** POST /login after the gate: the handle, the nonce, the authorization, then the two cookies. Always throws a 303. */
export async function startSignIn(request: Request, cookies: Cookies, deadline: AbortSignal): Promise<never> {
  const form = await request.formData();
  const handle = typedHandle(single(form, "handle") ?? "");
  if (handle === null) back("login.handle_invalid");
  return go(await services().accounts.startSignIn(handle, formNonce(request), deadline), cookies);
}

/** POST /login/create: as startSignIn, at the sign-up server's account creation page. Always throws a 303. */
export async function startSignUp(request: Request, cookies: Cookies, deadline: AbortSignal): Promise<never> {
  return go(await services().accounts.startSignUp(formNonce(request), deadline), cookies);
}

/**
 * POST /login/again: a fresh authorization for the signed-in member's own DID, for a sign-in from before a permission
 * unset now asks for. This session stays until the new sign-in is in (`completeSignIn` ends it then), so one that is
 * refused or given up leaves the member signed in; `next` brings them back to the page they were on. Always throws a 303.
 */
export async function startSignInAgain(
  request: Request,
  member: Member,
  next: string | null,
  cookies: Cookies,
  deadline: AbortSignal,
): Promise<never> {
  const nonce = browserNonce(request);
  const started = await services().accounts.startSignIn(member.did, nonce, deadline, member.token);
  if (!started.ok) back(started.code);
  giveNonce(request, cookies, nonce);
  if (next !== null && SITE_PATH.test(next)) putCookie(cookies, "next", next);
  return go(started, cookies);
}

/**
 * POST /login/reconnect: a new grant for a signed-in member whose own server ended the last one. The callback answers
 * this same session (backend's `reconnected`), so nothing the member confirmed changes. Throws a 303 once it started,
 * and answers the refusal when it did not.
 */
export async function startReconnect(
  request: Request,
  member: Member,
  next: string | null,
  cookies: Cookies,
  deadline: AbortSignal,
): Promise<Refusal> {
  const nonce = browserNonce(request);
  const started = await services().accounts.startReconnect(member.token, nonce, deadline);
  if (!started.ok) return started;
  giveNonce(request, cookies, nonce);
  if (next !== null && SITE_PATH.test(next)) putCookie(cookies, "next", next);
  return go(started, cookies);
}

function go(started: Awaited<ReturnType<Accounts["startSignIn"]>>, cookies: Cookies): never {
  if (!started.ok) {
    // The browser's last sign-in went through, but it sent no session. One that lost its session needs a new nonce, or it
    // would be refused again and again, and the form it goes back to gives one. From one that has it by now this takes
    // nothing.
    if (started.code === "login.already_signed_in") dropCookie(cookies, "nonce");
    back(started.code);
  }
  const target = allowed(started.url);
  if (target === null) {
    services().log.warn("oauth.authorize_failed", { kind: "insecure_target" });
    back("login.failed");
  }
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
 * nonce backend is asked too: it refuses, and ends the sign-in, so nobody finishes it with the address of this page.
 * `address` is the one a sign-in keeps, null when the edge names none. A refusal returns to the form with its code and
 * touches no session. A browser signed in as someone else is one, and so is a sign-in that
 * another one was started after: one browser, one account, whichever answer lands last.
 * No answer clears the nonce or the target: by the time it lands, both can be those of a sign-in started since. They
 * expire by themselves, and backend takes each sign-in once.
 * Always throws a 303.
 */
export async function completeSignIn(
  request: Request,
  cookies: Cookies,
  address: string | null,
  deadline: AbortSignal,
): Promise<never> {
  const { accounts, log } = services();
  const query = new URL(request.url).search.slice(1);
  const nonce = nonceOf(request);
  if (query === "" || query.length > MAX_QUERY) back("login.expired");
  const held = cookieValue(request.headers.get("cookie"), "session");
  const completed = await accounts
    .completeSignIn(query, nonce, { userAgent: request.headers.get("user-agent"), address, held }, deadline)
    .catch((cause: unknown) => {
      // Kit handles endpoint errors inside resolve; use its HttpError, as logout does, to retain the known status.
      if (cause instanceof AppError) error(cause.status, { message: cause.code });
      throw cause;
    });
  if (!completed.ok) {
    log.info("auth.login_denied", { code: completed.code });
    back(completed.code);
  }
  // The same member's session this browser held before ends now: one browser, one session. Best effort, so a failure
  // here never costs the member the sign-in; backend's expiry ends it otherwise.
  if (held !== null && held !== completed.token) {
    await accounts.signOut(held, nonce, deadline).catch(() => log.warn("auth.replaced_session_kept", {}));
  }
  // A reconnect answers the session the browser sent. Set again, its cookie could land over that of an account that
  // signed in since.
  if (held !== completed.token) putSessionCookie(cookies, completed.token);
  log.info("auth.login_succeeded", {});
  // Sent to sign in from the chat hop: back to it, with the door's value (routes/chat/sign-in).
  const chat = cookieValue(request.headers.get("cookie"), "chat");
  dropCookie(cookies, "chat");
  redirect(303, chat === null ? "/setup/continue" : `/chat/sign-in?${new URLSearchParams({ state: chat })}`);
}
