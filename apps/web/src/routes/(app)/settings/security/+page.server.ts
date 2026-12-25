// GET and POST /settings/security: passkeys, chat passkeys on unset.cc, signed-in browsers and connected apps. Backend
// does every check; this page carries WebAuthn's JSON. A second passkey, a rename or a removal first asks for a
// confirmation (`passkey_required`, a passkey alone for a rename; `strong_confirmation_required`, any but a code by
// email, once the member has a passkey or an authenticator app); the first passkey needs a recent sign-in
// (`sign_in_again`). This browser signs out at /logout so the AT Protocol grant ends with the account's last session.
import { fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import {
  authFinish,
  authRemove,
  authStart,
  backupNew,
  emailRemove,
  emailStart,
  emailVerify,
} from "#lib/server/confirm-methods.ts";
import { only } from "#lib/server/only.ts";
import { codeCheck, confirmCodeSend, confirmMethods, passkeyCheck, passkeyOptions } from "#lib/server/passkey-check.ts";
import { addPasskey, passkeyName, passkeyRefused, startPasskey } from "#lib/server/passkey-form.ts";
import { services } from "#lib/server/compose.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";
import { memberOf, refusalCode, shown } from "#lib/server/route.ts";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = memberOf(locals);
  const [read, browsers, chat, apps, confirm] = await Promise.all([
    services().accounts.passkeys(member.token, locals.deadline),
    services().accounts.devices(member.token, locals.deadline),
    services().accounts.chatPasskeys(member.token, locals.deadline),
    services().accounts.agents(member.token, locals.deadline),
    confirmMethods(locals),
  ]);
  for (const result of [read, browsers, chat, apps]) if (!result.ok) refusalCode(result, cookies);
  // Signing in again is the one refusal Try again cannot fix, so it keeps its own words and its Sign out button.
  const deviceSignInAgain = !browsers.ok && browsers.code === "devices.sign_in_again";
  return {
    passkeys: read.ok ? read.passkeys.map((each) => only(each, "id", "name", "provider", "synced", "createdAt")) : null,
    chatPasskeys: chat.ok ? chat.passkeys : null,
    devices: browsers.ok
      ? browsers.devices.map((each) => only(each, "id", "current", "label", "createdAt", "lastActiveAt", "address"))
      : null,
    agents: apps.ok
      ? apps.agents.map((each) => only(each, "clientId", "name", "scopes", "connectedAt", "lastUsedAt"))
      : null,
    devicesError: deviceSignInAgain ? messageOf("devices.sign_in_again") : null,
    deviceSignInAgain,
    confirm,
  };
};

export const actions = {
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

  // Adding a passkey (lib/server/passkey-form.ts).
  start: startPasskey,
  add: addPasskey,

  rename: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const id = single(form, "id");
    const name = passkeyName(form);
    if (id === null) return fail(400, { error: messageOf("security.not_found") });
    if (name === null) return fail(400, { error: messageOf("security.invalid"), renaming: id });
    const renamed = await services().accounts.renamePasskey(member.token, id, name, locals.deadline);
    if (!renamed.ok && renamed.code === "security.passkey_required") {
      return fail(403, {
        error: messageOf("security.rename_needs_passkey"),
        signInAgain: false,
        stepUp: true,
      });
    }
    if (!renamed.ok) return passkeyRefused(renamed, cookies);
    return { renamed: renamed.passkey.id };
  },

  remove: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const id = single(await request.formData(), "id");
    if (id === null) return fail(400, { error: messageOf("security.not_found") });
    const removed = await services().accounts.removePasskey(member.token, id, locals.deadline);
    if (!removed.ok) return passkeyRefused(removed, cookies);
    return { removed: id };
  },

  /** Deletes one of the member's chat passkeys; like removing a passkey, it first asks for the passkey step. */
  removeChat: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const id = single(await request.formData(), "id");
    if (id === null)
      return fail(400, {
        chatError: messageOf("security.not_found"),
        stepUp: false,
      });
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
    if (id === null)
      return fail(400, {
        devicesError: messageOf("devices.not_found"),
        deviceSignInAgain: false,
      });
    const ended = await services().accounts.endDevice(member.token, id, locals.deadline);
    if (!ended.ok) {
      return fail(ERROR_CODES[ended.code].status, {
        devicesError: shown(ended, cookies),
        deviceSignInAgain: ended.code === "devices.sign_in_again",
      });
    }
    return { ended: id };
  },

  endOthers: async ({ locals, cookies }) => {
    const member = memberOf(locals);
    const ended = await services().accounts.endOtherDevices(member.token, locals.deadline);
    if (!ended.ok) {
      return fail(ERROR_CODES[ended.code].status, {
        devicesError: shown(ended, cookies),
        deviceSignInAgain: ended.code === "devices.sign_in_again",
        stepUp: ended.code === "security.passkey_required",
      });
    }
    return { endedOthers: true };
  },

  /** Cuts one connected app off at once; it only removes access, so it asks no passkey step. */
  disconnect: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const clientId = single(await request.formData(), "clientId");
    if (clientId === null) return fail(400, { agentsError: messageOf("agents.not_found") });
    const disconnected = await services().accounts.disconnectAgent(member.token, clientId, locals.deadline);
    if (!disconnected.ok) {
      return fail(ERROR_CODES[disconnected.code].status, {
        agentsError: shown(disconnected, cookies),
      });
    }
    return { disconnected: clientId };
  },
} satisfies Actions;
