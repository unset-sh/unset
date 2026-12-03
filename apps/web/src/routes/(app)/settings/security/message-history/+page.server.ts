// GET /settings/security/message-history: the confirm screen for deleting the old messages chat key resets kept.
// POST ?/delete: backend deletes them for good (DELETE /me/chat/history), only after an unset.sh passkey assertion of
// the last five minutes (`passkey_required`): the page's script runs that step and sends the form again. A session
// that has ended sends the member to sign in again.
import { fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { passkeyCheck, passkeyOptions } from "#lib/server/passkey-check.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Actions } from "./$types";

export const actions: Actions = {
  // The passkey step deleting needs first (lib/server/passkey-check.ts).
  passkeyOptions,
  passkeyCheck,

  delete: async ({ locals, cookies }) => {
    if (locals.member === undefined) throw new Error("message-history: reached without a session");
    const deleted = await services().accounts.deleteChatHistory(locals.member.token, locals.deadline);
    if (deleted.ok) return { deleted: true };
    if (deleted.sessionEnded) {
      dropCookie(cookies, "session");
      redirect(303, withErrorParam("/login", deleted.code));
    }
    return fail(ERROR_CODES[deleted.code].status, {
      error: messageOf(deleted.code),
      stepUp: deleted.code === "security.passkey_required",
    });
  },
};
