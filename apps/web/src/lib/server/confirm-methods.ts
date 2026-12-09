// The form actions that add and remove the ways to confirm besides a passkey: an authenticator app with its backup
// codes, and an email for codes. Settings › Security and the setup pages share them. Each answers `fail()` with the
// text to show and `stepUp` when the API asks for a fresh confirmation first (`passkey_required`): the page's
// script then runs the confirm dialog and sends the same form again. A session that has ended goes to sign in.
import { type Action, type Cookies, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "../errors/index.ts";
import type { Refusal } from "./accounts/index.ts";
import { services } from "./compose.ts";
import { dropCookie } from "./sign-in/cookies.ts";
import { single } from "./sign-in/sign-in.ts";

function refused(refusal: Refusal, cookies: Cookies) {
  if (refusal.sessionEnded) {
    dropCookie(cookies, "session");
    redirect(303, withErrorParam("/login", refusal.code));
  }
  return fail(ERROR_CODES[refusal.code].status, {
    methodError: messageOf(refusal.code),
    stepUp: refusal.code === "security.passkey_required",
    signInAgain: refusal.code === "security.sign_in_again",
  });
}

const tokenOf = (locals: App.Locals): string => {
  if (locals.member === undefined) throw new Error("confirm-methods: reached without a session");
  return locals.member.token;
};
const SIX_DIGITS = /^[0-9]{6}$/;
// eslint-disable-next-line no-control-regex
const EMAIL = /^[^\s@\u0000-\u001f\u007f]{1,64}@[^\s@\u0000-\u001f\u007f]+\.[^\s@\u0000-\u001f\u007f]+$/;
const codeOf = (form: FormData) => (single(form, "code") ?? "").replace(/\s+/g, "");
const badCode = () => fail(400, { methodError: messageOf("security.code_refused"), stepUp: false, signInAgain: false });

/** The secret an `otpauth:` URI carries, for typing into an app by hand, in groups of four. */
export function secretOf(uri: string): string {
  const secret = /[?&]secret=([A-Z2-7]+)/i.exec(uri)?.[1] ?? "";
  return secret.toUpperCase().replace(/(.{4})(?=.)/g, "$1 ");
}

export const authStart: Action = async ({ locals, cookies }) => {
  const started = await services().accounts.startAuthenticator(tokenOf(locals), locals.deadline);
  if (!started.ok) return refused(started, cookies);
  return { authenticator: { uri: started.uri, secret: secretOf(started.uri), backupCodes: started.backupCodes } };
};

export const authFinish: Action = async ({ request, locals, cookies }) => {
  const code = codeOf(await request.formData());
  if (!SIX_DIGITS.test(code)) return badCode();
  const done = await services().accounts.finishAuthenticator(tokenOf(locals), code, locals.deadline);
  return done.ok ? { authAdded: true } : refused(done, cookies);
};

export const authRemove: Action = async ({ locals, cookies }) => {
  const done = await services().accounts.removeAuthenticator(tokenOf(locals), locals.deadline);
  return done.ok ? { authRemoved: true } : refused(done, cookies);
};

export const backupNew: Action = async ({ locals, cookies }) => {
  const done = await services().accounts.newBackupCodes(tokenOf(locals), locals.deadline);
  return done.ok ? { backupCodes: done.backupCodes } : refused(done, cookies);
};

export const emailStart: Action = async ({ request, locals, cookies }) => {
  const email = (single(await request.formData(), "email") ?? "").trim();
  // The API's own shape (confirmation/model.ts), so an address it would refuse says so rather than "that code didn't work".
  if (email.length > 254 || !EMAIL.test(email)) {
    return fail(400, {
      methodError: "Enter an email address, like you@example.com.",
      stepUp: false,
      signInAgain: false,
    });
  }
  const sent = await services().accounts.startSecurityEmail(tokenOf(locals), email, locals.deadline);
  return sent.ok ? { emailSent: email } : refused(sent, cookies);
};

export const emailVerify: Action = async ({ request, locals, cookies }) => {
  const code = codeOf(await request.formData());
  if (!SIX_DIGITS.test(code)) return badCode();
  const done = await services().accounts.verifySecurityEmail(tokenOf(locals), code, locals.deadline);
  return done.ok ? { emailAdded: true } : refused(done, cookies);
};

export const emailRemove: Action = async ({ locals, cookies }) => {
  const done = await services().accounts.removeSecurityEmail(tokenOf(locals), locals.deadline);
  return done.ok ? { emailRemoved: true } : refused(done, cookies);
};
