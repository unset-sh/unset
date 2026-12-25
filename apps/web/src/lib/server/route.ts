// What the member-only routes share: the member the gate let through, a refusal shown on the page (or, when the
// session ended, the way back to sign in), and a refusal as a plain-text answer to a script's request.
import { type Cookies, redirect } from "@sveltejs/kit";
import { AppError, ERROR_CODES, type ErrorCode, messageOf, withErrorParam } from "#lib/errors/index.ts";
import type { Refusal } from "#lib/server/accounts/index.ts";
import { requestPage } from "#lib/server/request.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";

/** The gate let only a member through (policy `session: "required"`); anything else is a wiring bug. */
export function memberOf(locals: App.Locals): Member {
  if (locals.member === undefined) throw new Error("a member-only route was reached without a session");
  return locals.member;
}

/** Sends a member whose AT Protocol grant ended to reconnect, and back to the page they were on after. */
export function toReconnect(): never {
  redirect(303, `/login/reconnect?${new URLSearchParams({ next: requestPage() })}`);
}

/** The refusal's code, after sending a member whose session ended to sign in again, or whose grant ended to reconnect. */
export function refusalCode(refusal: Refusal, cookies: Cookies): ErrorCode {
  if (refusal.code === "login.reconnect") toReconnect();
  if (refusal.sessionEnded) {
    dropCookie(cookies, "session");
    redirect(303, withErrorParam("/login", refusal.code));
  }
  return refusal.code;
}

/** The refusal's message for the page, after sending a member whose session ended to sign in again. */
export const shown = (refusal: Refusal, cookies: Cookies): string => messageOf(refusalCode(refusal, cookies));

/** For a call's `catch`: a failure with a catalog code as a refusal. Anything else, a redirect too, is thrown on as it is. */
export const asRefusal = (cause: unknown) => {
  if (cause instanceof AppError) return { ok: false as const, code: cause.code };
  throw cause;
};

/** A refusal as a script reads it: the code alone, in plain text, with its status. */
export const plainRefusal = (code: ErrorCode, headers: Record<string, string> = {}): Response =>
  new Response(`${code}\n`, {
    status: ERROR_CODES[code].status,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  });
