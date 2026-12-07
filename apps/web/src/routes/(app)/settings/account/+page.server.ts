// GET /settings/account: the member's handle and DID, read with their profile, and their sign-in server, where they
// change their password and email; a session that has ended sends the member to sign in again. POST ?/delete: deletes
// their unset.sh account once they typed their handle (or DID) to confirm; backend erases what unset.sh keeps and ends
// its grant, and this browser's cookie goes with it. With `records=delete` it first deletes what Unset saved on their
// PDS, which only works while the grant lasts. A member with
// a way to confirm uses it first (`passkey_required`): the page's script runs that step and sends the form again, and
// without script the page shows the code forms (confirmCodeSend, codeCheck), so it works with no script either; a member
// whose only way is a passkey gets a code to their sign-in server's confirmed address (deletionCodeSend, deletionCodeCheck).
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { confirmsDeletion, type ShownAccount } from "#lib/account/confirm-delete.ts";
import { ERROR_CODES, type ErrorCode, messageOf } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import {
  codeCheck,
  confirmCodeSend,
  confirmMethods,
  deletionCodeCheck,
  deletionCodeSend,
  passkeyCheck,
  passkeyOptions,
} from "#lib/server/passkey-check.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import { memberOf, refusalCode } from "#lib/server/route.ts";
import type { Actions, PageServerLoad } from "./$types";

/** Where a deleted account lands: the signed-out page, told to say the account is gone. */
const DELETED_PATH = "/signed-out?deleted=1";

/** The member's account as the page shows it, or the refusal's code. */
async function accountOf(member: Member, locals: App.Locals, cookies: Cookies): Promise<ShownAccount | ErrorCode> {
  const read = await services().accounts.profile(member.token, locals.deadline);
  if (!read.ok) return refusalCode(read, cookies);
  return { did: read.profile.did, handle: read.profile.handle ?? null };
}

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = memberOf(locals);
  const [account, confirm, server] = await Promise.all([
    accountOf(member, locals, cookies),
    confirmMethods(locals),
    services()
      .accounts.signInServer(member.token, locals.deadline)
      .catch(() => null),
  ]);
  if (typeof account === "string") return { account: null, error: messageOf(account), confirm, server };
  return { account, error: null, confirm, server };
};

export const actions: Actions = {
  // The passkey step deleting needs first (lib/server/passkey-check.ts).
  passkeyOptions,
  passkeyCheck,
  confirmCodeSend,
  codeCheck,
  // A member whose only way is a passkey, without script: a code to their sign-in server's confirmed address.
  deletionCodeSend,
  deletionCodeCheck,

  /** Deletes the member's unset.sh account, once the typed confirmation names it. */
  delete: async ({ request, locals, cookies, setHeaders }) => {
    const member = memberOf(locals);
    const refused = (code: ErrorCode) =>
      fail(ERROR_CODES[code].status, {
        deleteError: messageOf(code),
        signInAgain: code === "account.sign_in_again",
        stepUp: code === "security.passkey_required",
      });
    // The account is read again here rather than taken from the form, so the confirmation is checked against the
    // account this session belongs to.
    const account = await accountOf(member, locals, cookies);
    if (typeof account === "string") return refused(account);
    const form = await request.formData();
    if (!confirmsDeletion(single(form, "confirm") ?? "", account)) {
      return refused("account.confirm_mismatch");
    }
    const records = single(form, "records") === "delete";
    const deleted = await services().accounts.deleteAccount(member.token, locals.deadline, records);
    if (!deleted.ok) return refused(refusalCode(deleted, cookies));
    services().log.info("auth.account_deleted", {});
    // As at sign-out (routes/logout): the browser clears this origin's storage and cache too (Clear-Site-Data "cache" and "storage").
    setHeaders({ "clear-site-data": '"cache", "storage"' });
    dropCookie(cookies, "session");
    dropCookie(cookies, "nonce");
    dropCookie(cookies, "target");
    redirect(303, DELETED_PATH);
  },
};
