// GET and POST /settings/devices: the browsers the member is signed in on, and signing one out (Alex, 2026-11-26).
// Backend lists and ends them through Better Auth; this browser signs out at /logout instead, so the AT Protocol grant
// ends with the account's last session. There is no "sign out everywhere". A plain form, so it works with no script.
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import type { Refusal } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import { deviceLabel } from "./device-label.ts";
import type { Actions, PageServerLoad } from "./$types";

/** The gate let only a member through (policy `session: "required"`); anything else is a wiring bug. */
function memberOf(locals: App.Locals): Member {
  if (locals.member === undefined) throw new Error("devices: reached without a session");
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
  const read = await services().accounts.devices(member.token, locals.deadline);
  if (!read.ok) {
    return { devices: null, error: shown(read, cookies), signInAgain: read.code === "devices.sign_in_again" };
  }
  // The label is made here, so the page never holds a User-Agent.
  const devices = read.devices.map(({ userAgent, ...device }) => ({ ...device, label: deviceLabel(userAgent) }));
  return { devices, error: null, signInAgain: false };
};

export const actions: Actions = {
  /** Signs out another of the member's browsers. */
  end: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const id = single(await request.formData(), "id");
    if (id === null) return fail(400, { error: messageOf("devices.not_found"), signInAgain: false });
    const ended = await services().accounts.endDevice(member.token, id, locals.deadline);
    if (!ended.ok) {
      return fail(ERROR_CODES[ended.code].status, {
        error: shown(ended, cookies),
        signInAgain: ended.code === "devices.sign_in_again",
      });
    }
    return { ended: id };
  },
};
