// Adding a passkey, in Settings › Security and in setup: the start and its finish, each a form action, and what the
// other passkey forms of Settings share with them, a refusal and a name. Backend does every check; these carry
// WebAuthn's JSON.
import { type Cookies, type RequestEvent, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import type { Refusal } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { stepUpFor } from "#lib/server/confirm-methods.ts";
import { memberOf, shown } from "#lib/server/route.ts";
import { cookieValue, dropCookie, putCookie } from "#lib/server/sign-in/cookies.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";

export const passkeyRefused = (refusal: Refusal, cookies: Cookies) =>
  fail(ERROR_CODES[refusal.code].status, {
    error: shown(refusal, cookies),
    signInAgain: refusal.code === "security.sign_in_again",
    // The page's script runs the passkey step (#lib/passkey/confirm.ts), then sends the same form again.
    ...stepUpFor(refusal.code),
  });

/** A name as backend takes it: 1 to 64 characters, not only spaces. */
export const passkeyName = (form: FormData): string | null => {
  const name = single(form, "name")?.trim() ?? "";
  return name.length > 0 && name.length <= 64 ? name : null;
};

/** The authenticator's answer, a JSON object, or null for anything else. */
function answerOf(form: FormData): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(single(form, "response") ?? "");
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Starts adding a passkey: the options go to the page's script, the ceremony into this browser's cookie only. */
export async function startPasskey({ locals, cookies }: Pick<RequestEvent, "locals" | "cookies">) {
  const member = memberOf(locals);
  const started = await services().accounts.startPasskey(member.token, locals.deadline);
  if (!started.ok) return passkeyRefused(started, cookies);
  putCookie(cookies, "passkey", started.registration.ceremony);
  return { options: started.registration.options };
}

/** Finishes it with the authenticator's answer, bound to the start by the cookie, which is then spent. */
export async function addPasskey({ request, locals, cookies }: Pick<RequestEvent, "request" | "locals" | "cookies">) {
  const member = memberOf(locals);
  const form = await request.formData();
  const ceremony = cookieValue(request.headers.get("cookie"), "passkey");
  dropCookie(cookies, "passkey");
  if (ceremony === null) return fail(400, { error: messageOf("security.expired") });
  const response = answerOf(form);
  if (response === null) return fail(400, { error: messageOf("security.refused") });
  const name = single(form, "name")?.trim() ? passkeyName(form) : undefined;
  if (name === null) return fail(400, { error: messageOf("security.invalid") });
  const added = await services().accounts.addPasskey(
    member.token,
    { ceremony, response, ...(name === undefined ? {} : { name }) },
    locals.deadline,
  );
  if (!added.ok) return passkeyRefused(added, cookies);
  return { added: added.passkey.id };
}
