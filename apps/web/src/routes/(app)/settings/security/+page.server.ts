// GET and POST /settings/security: the member's passkeys and security keys, their chat passkeys on unset.cc, and the
// browsers they are signed in on.
// Backend does every check through Better Auth (its passkey plugin, and its sessions for the browsers); this page only
// carries WebAuthn's JSON between the browser and backend.
// Adding one runs the browser's `navigator.credentials.create`, so it needs script; renaming and removing are plain
// forms that work without it. A session that has ended sends the member to sign in again. Adding a passkey beside
// another and removing one first ask for one of them (`passkey_required`): with script the page runs that step and
// sends the form again; the first passkey needs a recent sign-in instead (`sign_in_again`). Another browser signs out
// with a plain form; this one signs out at /logout instead, so the AT Protocol grant ends with the account's last
// session. There is no "sign out everywhere".
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { messageOf, withErrorParam } from "#lib/errors/index.ts";
import {
  authFinish,
  authRemove,
  authStart,
  backupNew,
  emailRemove,
  emailStart,
  emailVerify,
} from "#lib/server/confirm-methods.ts";
import { codeCheck, confirmCodeSend, confirmMethods, passkeyCheck, passkeyOptions } from "#lib/server/passkey-check.ts";
import { ERROR_CODES } from "#lib/errors/index.ts";
import type { Refusal } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { cookieValue, dropCookie, putCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

/** The gate let only a member through (policy `session: "required"`); anything else is a wiring bug. */
function memberOf(locals: App.Locals): Member {
  if (locals.member === undefined) throw new Error("security: reached without a session");
  return locals.member;
}

/** A gone session clears the cookie and goes to sign in; any other refusal is the text the page shows. */
function shown(refusal: Refusal, cookies: Cookies): string {
  if (refusal.sessionEnded) {
    dropCookie(cookies, "session");
    redirect(303, withErrorParam("/login", refusal.code));
  }
  return messageOf(refusal.code);
}
const refused = (refusal: Refusal, cookies: Cookies) =>
  fail(ERROR_CODES[refusal.code].status, {
    error: shown(refusal, cookies),
    signInAgain: refusal.code === "security.sign_in_again",
    // The page's script runs the passkey step (#lib/passkey/confirm.ts), then sends the same form again.
    stepUp: refusal.code === "security.passkey_required",
  });

/** A name as backend takes it: 1 to 64 characters, not only spaces. */
const nameOf = (form: FormData): string | null => {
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

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = memberOf(locals);
  const [read, browsers, chat, confirm] = await Promise.all([
    services().accounts.passkeys(member.token, locals.deadline),
    services().accounts.devices(member.token, locals.deadline),
    services().accounts.chatPasskeys(member.token, locals.deadline),
    confirmMethods(locals),
  ]);
  const chatPasskeys = chat.ok
    ? { chatPasskeys: chat.passkeys, chatError: null }
    : { chatPasskeys: null, chatError: shown(chat, cookies) };
  const devices = browsers.ok
    ? {
        devices: browsers.devices,
        devicesError: null,
        deviceSignInAgain: false,
      }
    : {
        devices: null,
        devicesError: shown(browsers, cookies),
        deviceSignInAgain: browsers.code === "devices.sign_in_again",
      };
  if (!read.ok) return { passkeys: null, error: shown(read, cookies), ...devices, ...chatPasskeys, confirm };
  return { passkeys: read.passkeys, error: null, ...devices, ...chatPasskeys, confirm };
};

export const actions: Actions = {
  // The passkey step adding a second passkey and removing any need first (lib/server/passkey-check.ts).
  passkeyOptions,
  passkeyCheck,
  confirmCodeSend,
  codeCheck,
  // The other ways to confirm (lib/server/confirm-methods.ts).
  authStart,
  authFinish,
  authRemove,
  backupNew,
  emailStart,
  emailVerify,
  emailRemove,

  /** Starts adding a passkey: the options go to the page's script, the ceremony into this browser's cookie only. */
  start: async ({ locals, cookies }) => {
    const member = memberOf(locals);
    const started = await services().accounts.startPasskey(member.token, locals.deadline);
    if (!started.ok) return refused(started, cookies);
    putCookie(cookies, "passkey", started.registration.ceremony);
    return { options: started.registration.options };
  },

  /** Finishes it with the authenticator's answer, bound to the start by the cookie, which is then spent. */
  add: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const ceremony = cookieValue(request.headers.get("cookie"), "passkey");
    dropCookie(cookies, "passkey");
    if (ceremony === null) return fail(400, { error: messageOf("security.expired") });
    const response = answerOf(form);
    if (response === null) return fail(400, { error: messageOf("security.refused") });
    const name = single(form, "name")?.trim() ? nameOf(form) : undefined;
    if (name === null) return fail(400, { error: messageOf("security.invalid") });
    const added = await services().accounts.addPasskey(
      member.token,
      { ceremony, response, ...(name === undefined ? {} : { name }) },
      locals.deadline,
    );
    if (!added.ok) return refused(added, cookies);
    return { added: added.passkey.id };
  },

  rename: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const id = single(form, "id");
    const name = nameOf(form);
    if (id === null) return fail(400, { error: messageOf("security.not_found") });
    if (name === null) return fail(400, { error: messageOf("security.invalid"), renaming: id });
    const renamed = await services().accounts.renamePasskey(member.token, id, name, locals.deadline);
    if (!renamed.ok) return refused(renamed, cookies);
    return { renamed: renamed.passkey.id };
  },

  remove: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const id = single(await request.formData(), "id");
    if (id === null) return fail(400, { error: messageOf("security.not_found") });
    const removed = await services().accounts.removePasskey(member.token, id, locals.deadline);
    if (!removed.ok) return refused(removed, cookies);
    return { removed: id };
  },

  /** Deletes one of the member's chat passkeys; like removing a passkey, it first asks for the passkey step. */
  removeChat: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const id = single(await request.formData(), "id");
    if (id === null) return fail(400, { chatError: messageOf("security.not_found"), stepUp: false });
    const removed = await services().accounts.removeChatPasskey(member.token, id, locals.deadline);
    if (!removed.ok) {
      return fail(ERROR_CODES[removed.code].status, {
        chatError: shown(removed, cookies),
        stepUp: removed.code === "security.passkey_required",
      });
    }
    return { chatRemoved: id };
  },

  /** Signs out another of the member's browsers. */
  end: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const id = single(await request.formData(), "id");
    if (id === null) return fail(400, { devicesError: messageOf("devices.not_found"), deviceSignInAgain: false });
    const ended = await services().accounts.endDevice(member.token, id, locals.deadline);
    if (!ended.ok) {
      return fail(ERROR_CODES[ended.code].status, {
        devicesError: shown(ended, cookies),
        deviceSignInAgain: ended.code === "devices.sign_in_again",
      });
    }
    return { ended: id };
  },
};
