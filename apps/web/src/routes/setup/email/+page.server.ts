// GET and POST /setup/email: where the confirmed-email gate (hooks.server.ts, lib/server/sign-in/email-gate.ts) sends
// a member whose sign-in server says their email is not confirmed. unset.sh sends no mail and never sees the address:
// the member confirms it with their sign-in server, then asks for a check here.
import { fail, redirect } from "@sveltejs/kit";
import { AppError, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import { afterEmailCheck, SIGNED_IN_PATH } from "#lib/server/sign-in/email-gate.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import type { Actions, PageServerLoad } from "./$types";

/** The gate puts the member here (policy `onboarding`); without one it already sent the visitor to sign in. */
function memberOf(locals: App.Locals): Member {
  if (locals.member === undefined) throw new Error("setup/email: reached without a session");
  return locals.member;
}

export const load: PageServerLoad = async ({ locals }) => {
  const member = memberOf(locals);
  // Nothing to confirm: a member the gate lets through has no reason to stay.
  if (member.email !== "unconfirmed") redirect(303, SIGNED_IN_PATH);
  // Where the member confirms it; the page names no server when backend cannot say.
  const server = await services()
    .accounts.signInServer(member.token, locals.deadline)
    .catch(() => null);
  return { server };
};

export const actions: Actions = {
  default: async ({ locals, cookies }) => {
    const member = memberOf(locals);
    const checked = await services()
      .accounts.checkEmail(member.token, locals.deadline)
      .catch((cause: unknown) => {
        if (cause instanceof AppError && cause.code === "service.unavailable") return null;
        throw cause;
      });
    const after = afterEmailCheck(checked);
    if (after.next === "continue") redirect(303, SIGNED_IN_PATH);
    if (after.next === "sign_in") {
      dropCookie(cookies, "session");
      redirect(303, withErrorParam("/login", after.code));
    }
    // The check itself worked when the server answered "not confirmed": the page says so. No answer is a 503.
    return after.notice === "unavailable" ? fail(503, { notice: after.notice }) : { notice: after.notice };
  },
};
