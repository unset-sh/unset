// The passkey step: before chat opens on a new browser, and before a passkey is added or removed, the API asks
// for an assertion from one of the member's passkeys made in the last five minutes (`passkey_required`). These two
// form actions carry WebAuthn's JSON between the browser and the API, as Settings › Security does for adding one: the
// start's `ceremony` waits in this browser's `__Host-passkey` cookie, never in the page. A page adds them to its own
// actions and runs them with #lib/passkey/confirm.ts. They answer `fail()` with the text to show, never a redirect,
// since the chat box's frame cannot follow one to the sign-in page.
import { type Action, type Cookies, fail } from "@sveltejs/kit";
import { messageOf } from "../errors/index.ts";
import type { Refusal } from "./accounts/index.ts";
import { services } from "./compose.ts";
import { CHAT_STATE, cookieValue, dropCookie, putCookie } from "./sign-in/cookies.ts";
import { single } from "./sign-in/sign-in.ts";

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function refused(refusal: Refusal, cookies: Cookies) {
  if (refusal.sessionEnded) dropCookie(cookies, "session");
  return fail(refusal.sessionEnded ? 401 : 400, { error: messageOf(refusal.code) });
}
const signedOut = () => fail(401, { error: messageOf("login.session_ended") });

/** Starts the assertion: its options go to the page's `navigator.credentials.get`. */
export const passkeyOptions: Action = async ({ locals, cookies }) => {
  if (locals.member === undefined) return signedOut();
  const started = await services().accounts.startPasskeyCheck(locals.member.token, locals.deadline);
  if (!started.ok) return refused(started, cookies);
  putCookie(cookies, "passkey", started.check.ceremony);
  return { options: started.check.options };
};

/**
 * Finishes it with the authenticator's answer, bound to the start by the cookie, which is then spent. `forChatReset`
 * (/chat/confirm only): the form's `chatReset`, a chat hop's one-time value, says the assertion is made for that hop's
 * "Start setup again".
 */
export const checkPasskey = async ({ request, locals, cookies }: Parameters<Action>[0], forChatReset: boolean) => {
  if (locals.member === undefined) return signedOut();
  const ceremony = cookieValue(request.headers.get("cookie"), "passkey");
  dropCookie(cookies, "passkey");
  const form = await request.formData();
  const text = single(form, "response") ?? "";
  const chatReset = forChatReset ? (single(form, "chatReset") ?? "") : "";
  const response = text === "" ? null : parsed(text);
  if (ceremony === null) return fail(400, { error: messageOf("security.expired") });
  if (typeof response !== "object" || response === null || Array.isArray(response)) {
    return fail(400, { error: messageOf("security.refused") });
  }
  const checked = await services().accounts.checkPasskey(
    locals.member.token,
    { ceremony, response: response as Record<string, unknown>, ...(CHAT_STATE.test(chatReset) ? { chatReset } : {}) },
    locals.deadline,
  );
  return checked.ok ? { checked: true } : refused(checked, cookies);
};
export const passkeyCheck: Action = (event) => checkPasskey(event, false);
