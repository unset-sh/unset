// GET and POST /settings/blocked: the accounts the member blocked and muted, read from their private space, with a
// plain form to unblock or unmute each. A session that has ended sends the member to sign in again.
import { error, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = locals.member;
  if (member === undefined) throw new Error("blocked: reached without a session");
  const read = await services().accounts.hidden(member.token, locals.deadline);
  if (read.ok) return { blocked: read.blocked, muted: read.muted };
  if (read.sessionEnded) {
    dropCookie(cookies, "session");
    redirect(303, withErrorParam("/login", read.code));
  }
  error(ERROR_CODES[read.code].status, read.code);
};

export const actions: Actions = {
  /** Unblocks or unmutes one account; the page reads the lists again. */
  lift: async ({ request, locals, cookies }) => {
    const member = locals.member;
    if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
    const form = await request.formData();
    const did = form.get("did");
    const which = form.get("which");
    const name = form.get("name");
    if (typeof did !== "string" || !did.startsWith("did:") || (which !== "block" && which !== "mute"))
      return fail(400, { error: messageOf("http.bad_request") });
    const done = await services().accounts.setSafety(member.token, did, which, false, locals.deadline);
    if (!done.ok) {
      if (done.sessionEnded) {
        dropCookie(cookies, "session");
        redirect(303, withErrorParam("/login", done.code));
      }
      return fail(ERROR_CODES[done.code].status, { error: messageOf(done.code) });
    }
    const who = typeof name === "string" && name !== "" ? name.slice(0, 200) : "That account";
    return { lifted: `${who} is ${which === "block" ? "unblocked" : "unmuted"}.` };
  },
};
