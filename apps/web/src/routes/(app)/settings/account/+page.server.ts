// GET /settings/account: the member's handle, DID, sign-in server and new-member limits. POST ?/delete: deletes the unset.sh account once
// the member typed their handle (or DID); backend erases what unset.sh keeps and ends its grant. With `records=delete`
// it first deletes what unset saved on their PDS, which only works while the grant lasts. One that began so and stopped
// deletes the rest of it too, unless the form says `records=keep`. A form from a page that said otherwise about that
// (`begun`) deletes nothing: the page then says how it is and asks again. A member with a way to
// confirm uses it first (`passkey_required`); without script the page shows the code forms. One who cannot use it
// asks for deletion instead (?/requestDeletion), which can be used after its wait and cancelled (?/cancelDeletion).
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { confirmsDeletion, type ShownAccount } from "#lib/account/confirm-delete.ts";
import { ERROR_CODES, type ErrorCode, messageOf } from "#lib/errors/index.ts";
import type { Trust } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { deletionStateOf } from "#lib/server/deletion.ts";
import { only } from "#lib/server/only.ts";
import { codeCheck, confirmCodeSend, confirmMethods, passkeyCheck, passkeyOptions } from "#lib/server/passkey-check.ts";
import { dropSignedIn } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import { memberOf, refusalCode } from "#lib/server/route.ts";
import type { Actions, PageServerLoad } from "./$types";

/** Where a deleted account lands: the signed-out page, told to say the account is gone. */
const DELETED_PATH = "/signed-out?deleted=1";
/** The same page, for a deletion that goes on after the member left. */
const DELETING_PATH = "/signed-out?deleted=soon";

/** The member's account as the page shows it, or the refusal's code. */
async function accountOf(member: Member, locals: App.Locals, cookies: Cookies): Promise<ShownAccount | ErrorCode> {
  const read = await services().accounts.profile(member.token, locals.deadline);
  if (!read.ok) return refusalCode(read, cookies);
  return { did: read.profile.did, handle: read.profile.handle ?? null };
}

/** Codes the export download comes back with (./export/+server.ts); any other value is ignored. */
const EXPORT_ERRORS = new Set<ErrorCode>([
  "export.sign_in_again",
  "export.forbidden",
  "export.passkey_required",
  "export.unavailable",
]);

const trustOf = (trust: Trust) =>
  trust.limited ? only(trust, "limited", "reason", "liftsAt", "waysNeeded", "ways", "today") : only(trust, "limited");

export const load: PageServerLoad = async ({ locals, cookies, url }) => {
  const given = url.searchParams.getAll("export_error");
  const asked = given.length === 1 ? given[0] : undefined;
  const exportError = EXPORT_ERRORS.has(asked as ErrorCode) ? messageOf(asked as ErrorCode) : null;
  const member = memberOf(locals);
  const [account, confirm, server, trust, deletion] = await Promise.all([
    accountOf(member, locals, cookies),
    confirmMethods(locals),
    services()
      .accounts.signInServer(member.token, locals.deadline)
      .catch(() => null),
    services()
      .accounts.trust(member.token, locals.deadline)
      .then((read) => (read.ok ? trustOf(read.trust) : null))
      .catch(() => null),
    deletionStateOf(locals, member)
      .then((read) => (read.ok ? only(read.state, "request", "begun", "waitS", "windowS", "deleted", "kept") : null))
      .catch(() => null),
  ]);
  return {
    account: typeof account === "string" ? null : account,
    confirm,
    server,
    trust,
    deletion,
    now: new Date().toISOString(),
    exportError,
    exportStepUp: asked === "export.passkey_required",
    exportSignInAgain: asked === "export.sign_in_again",
  };
};

const requestRefused = (code: ErrorCode) => fail(ERROR_CODES[code].status, { requestError: messageOf(code) });

export const actions = {
  // The passkey step deleting needs first (lib/server/passkey-check.ts).
  passkeyOptions,
  passkeyCheck,
  confirmCodeSend,
  codeCheck,

  requestDeletion: async ({ locals, cookies }) => {
    const asked = await services().accounts.requestDeletion(memberOf(locals).token, locals.deadline);
    if (!asked.ok) return requestRefused(refusalCode(asked, cookies));
    return { requested: true };
  },

  /** Cancels the request the page showed, so one opened before a newer request leaves that one. */
  cancelDeletion: async ({ request, locals, cookies }) => {
    const id = single(await request.formData(), "request");
    if (!id) return requestRefused("account.no_request");
    const cancelled = await services().accounts.cancelDeletion(memberOf(locals).token, id, locals.deadline);
    if (!cancelled.ok) return requestRefused(refusalCode(cancelled, cookies));
    return { cancelled: true };
  },

  /** Deletes the member's unset.sh account, once the typed confirmation names it. */
  delete: async ({ request, locals, cookies, setHeaders }) => {
    const member = memberOf(locals);
    const refused = (code: ErrorCode) =>
      fail(ERROR_CODES[code].status, {
        deleteError: messageOf(code),
        signInAgain: code === "account.sign_in_again" || code === "account.records_refused",
        stepUp: code === "security.passkey_required",
        changed: code === "account.deletion_changed",
      });
    // Read again, so the confirmation is checked against the account this session belongs to.
    const account = await accountOf(member, locals, cookies);
    if (typeof account === "string") return refused(account);
    const form = await request.formData();
    if (!confirmsDeletion(single(form, "confirm") ?? "", account)) {
      return refused("account.confirm_mismatch");
    }
    const asked = single(form, "records");
    // Neither: the API keeps them, or goes on with a deletion that has begun, which takes them.
    const records = asked === "delete" || asked === "keep" ? asked : undefined;
    // What the page said when the form was sent; without it the page could not say.
    const told = single(form, "begun");
    const begun = told === "yes" || told === "no" ? told : undefined;
    const deleted = await services().accounts.deleteAccount(member.token, locals.deadline, {
      ...(records === undefined ? {} : { records }),
      ...(begun === undefined ? {} : { begun }),
    });
    if (!deleted.ok) return refused(refusalCode(deleted, cookies));
    services().log.info("auth.account_deleted", {});
    // As at sign-out: the browser clears this origin's storage and cache too (Clear-Site-Data).
    setHeaders({ "clear-site-data": '"cache", "storage"' });
    dropSignedIn(cookies);
    redirect(303, `${deleted.finished ? DELETED_PATH : DELETING_PATH}${deleted.recordsLeft ? "&records=left" : ""}`);
  },
} satisfies Actions;
