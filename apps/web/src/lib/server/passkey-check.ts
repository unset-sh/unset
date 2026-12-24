// The passkey step: before chat opens on a new browser, and before a passkey is added or removed, the API asks for an
// assertion made in the last five minutes. These form actions carry WebAuthn's JSON between browser and API, keeping the
// start's `ceremony` in the `__Host-passkey` cookie. `purpose` says what the page asked the member to confirm, where the
// API takes no confirmation made for something else. They answer `fail()`, never a redirect, since the chat frame cannot follow one.
import { type Action, type Cookies, fail } from "@sveltejs/kit";
import { messageOf } from "../errors/index.ts";
import type { CodeMethod, ConfirmMethods, Refusal } from "./accounts/index.ts";
import { services } from "./compose.ts";
import { only } from "./only.ts";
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

/** What the posted form asks to confirm, as the API names it; nothing for the rest. */
const purposeOf = (form: FormData) =>
  single(form, "purpose") === "account_deletion" ? ({ purpose: "account_deletion" } as const) : {};

/** Starts the assertion: its options go to the page's `navigator.credentials.get`. */
export const passkeyOptions = async ({ locals, cookies }: Parameters<Action>[0]) => {
  if (locals.member === undefined) return signedOut();
  const started = await services().accounts.startPasskeyCheck(locals.member.token, locals.deadline);
  if (!started.ok) return refused(started, cookies);
  putCookie(cookies, "passkey", started.check.ceremony);
  return { options: started.check.options };
};

/** Finishes it with the authenticator's answer, bound to the start by the cookie, which is then spent. `forChatReset` (/chat/confirm only) ties it to a chat hop's "Start setup again". */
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
    {
      ceremony,
      response: response as Record<string, unknown>,
      ...(CHAT_STATE.test(chatReset) ? { chatReset } : {}),
      ...purposeOf(form),
    },
    locals.deadline,
  );
  return checked.ok ? { checked: true } : refused(checked, cookies);
};
export const passkeyCheck = (event: Parameters<Action>[0]) => checkPasskey(event, false);

// The same step with a code instead of a passkey (an authenticator app, an email, a backup code), for a member who has
// one of those (`confirmMethods`). The API keeps either kind of confirmation the same way.

/** The member's ways to confirm, for the page's confirm dialog; null when they could not be read. */
export async function confirmMethods(locals: App.Locals): Promise<ConfirmMethods | null> {
  if (locals.member === undefined) return null;
  const read = await services().accounts.confirmMethods(locals.member.token, locals.deadline);
  return read.ok ? only(read.methods, "passkeys", "authenticator", "backupCodes", "email") : null;
}

/** Emails a confirmation code to the member's proven address. */
export const confirmCodeSend = async ({ locals, cookies }: Parameters<Action>[0]) => {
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
    { method, code, ...(CHAT_STATE.test(chatReset) ? { chatReset } : {}), ...purposeOf(form) },
    locals.deadline,
  );
  return checked.ok ? { checked: true } : refused(checked, cookies);
};
export const codeCheck = (event: Parameters<Action>[0]) => checkCode(event, false);
