// GET and POST /settings/privacy: who sees the member's profile, and a form to choose. Backend keeps the choice on
// the member's main page (sh.unset.actor.page/self) and with the authorizer; a session that has ended sends the
// member to sign in again.
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import type { Refusal, Visibility } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

const LEVELS: ReadonlySet<string> = new Set<Visibility>(["public", "signed-in", "owner-only"]);

/** The gate let only a member through (policy `session: "required"`); anything else is a wiring bug. */
function memberOf(locals: App.Locals): Member {
  if (locals.member === undefined) throw new Error("privacy: reached without a session");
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

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = memberOf(locals);
  const read = await services().accounts.visibility(member.token, locals.deadline);
  if (!read.ok) return { visibility: null, error: shown(read, cookies) };
  return { visibility: read.visibility, error: null };
};

export const actions: Actions = {
  default: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const chosen = single(await request.formData(), "visibility");
    if (chosen === null || !LEVELS.has(chosen)) return fail(400, { error: messageOf("profile.invalid") });
    const saved = await services().accounts.setVisibility(member.token, chosen as Visibility, locals.deadline);
    if (!saved.ok) return fail(ERROR_CODES[saved.code].status, { error: shown(saved, cookies) });
    return { saved: saved.visibility, unmoved: saved.unmoved ?? 0 };
  },
};
