// The passkey step: before chat opens on a new browser, and before a passkey is added or removed, the API asks
// for an assertion from one of the member's passkeys made in the last five minutes (`passkey_required`). These two
// form actions carry WebAuthn's JSON between the browser and the API, as Settings › Security does for adding one: the
// start's `ceremony` waits in this browser's `__Host-passkey` cookie, never in the page. A page adds them to its own
// actions and runs them with #lib/passkey/confirm.ts. They answer `fail()` with the text to show, never a redirect,
// since the chat box's frame cannot follow one to the sign-in page.
import { type Action, type Cookies, fail } from "@sveltejs/kit";
import { messageOf } from "../errors/index.ts";
import type { CodeMethod, ConfirmMethods, Refusal } from "./accounts/index.ts";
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

// The same step with a code instead of a passkey (an authenticator app, an email, a backup code), for a member who has
// one of those (`confirmMethods`). The API keeps either kind of confirmation the same way.

/** The member's ways to confirm, for the page's confirm dialog; null when they could not be read. */
export async function confirmMethods(locals: App.Locals): Promise<ConfirmMethods | null> {
  if (locals.member === undefined) return null;
  const read = await services().accounts.confirmMethods(locals.member.token, locals.deadline);
  return read.ok ? read.methods : null;
}

/** Emails a confirmation code to the member's proven address. */
export const confirmCodeSend: Action = async ({ locals, cookies }) => {
  if (locals.member === undefined) return signedOut();
  const sent = await services().accounts.sendConfirmCode(locals.member.token, locals.deadline);
  return sent.ok ? { sent: true } : refused(sent, cookies);
};

const METHODS: readonly CodeMethod[] = ["authenticator", "email", "backup"];
/** Six digits, or a backup code (`xxxxx-xxxxx`); spaces the member typed are dropped. */
const CODE = /^(?:[0-9]{6}|[A-Za-z0-9]{5}-[A-Za-z0-9]{5})$/;

/** Confirms with a code; `forChatReset` as for `checkPasskey`. */
export const checkCode = async ({ request, locals, cookies }: Parameters<Action>[0], forChatReset: boolean) => {
  if (locals.member === undefined) return signedOut();
  const form = await request.formData();
  const method = single(form, "method") as CodeMethod | null;
  const code = (single(form, "code") ?? "").replace(/\s+/g, "");
  const chatReset = forChatReset ? (single(form, "chatReset") ?? "") : "";
  if (method === null || !METHODS.includes(method) || !CODE.test(code)) {
    return fail(400, { error: messageOf("security.code_refused") });
  }
  const checked = await services().accounts.checkCode(
    locals.member.token,
    { method, code, ...(CHAT_STATE.test(chatReset) ? { chatReset } : {}) },
    locals.deadline,
  );
  return checked.ok ? { checked: true } : refused(checked, cookies);
};
export const codeCheck: Action = (event) => checkCode(event, false);

// For a member whose only way to confirm is a passkey, which needs script: a code mailed to the address their sign-in
// server confirms. It opens deleting the account and nothing else, so only the account page adds these.

/** Emails the deletion code. */
export const deletionCodeSend: Action = async ({ locals, cookies }) => {
  if (locals.member === undefined) return signedOut();
  const sent = await services().accounts.sendDeletionCode(locals.member.token, locals.deadline);
  return sent.ok ? { sent: true } : refused(sent, cookies);
};

/** Confirms deleting the account with the deletion code. */
export const deletionCodeCheck: Action = async ({ request, locals, cookies }) => {
  if (locals.member === undefined) return signedOut();
  const code = (single(await request.formData(), "code") ?? "").replace(/\s+/g, "");
  if (!/^[0-9]{6}$/.test(code)) return fail(400, { error: messageOf("security.code_refused") });
  const checked = await services().accounts.checkDeletionCode(locals.member.token, code, locals.deadline);
  return checked.ok ? { checked: true } : refused(checked, cookies);
};
