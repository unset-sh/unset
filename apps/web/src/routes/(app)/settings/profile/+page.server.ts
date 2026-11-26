// GET and POST /settings/profile: the member's DID, handle, display name and description, and a form to change them. Backend reads and
// writes the member's own record on their PDS; a session that has ended sends the member to sign in again.
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import type { ProfileEdit, ProfileField, Refusal } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

/** The longest value backend takes for each field, in UTF-16 code units (its ProfileEditBody); it checks the rest. */
const MAX: Record<ProfileField, number> = { displayName: 640, description: 2560 };

/** The gate let only a member through (policy `session: "required"`); anything else is a wiring bug. */
function memberOf(locals: App.Locals): Member {
  if (locals.member === undefined) throw new Error("profile: reached without a session");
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
  const read = await services().accounts.profile(member.token, locals.deadline);
  if (!read.ok) return { profile: null, error: shown(read, cookies) };
  return { profile: read.profile, error: null };
};

export const actions: Actions = {
  default: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const data = await request.formData();
    const edit: { -readonly [F in ProfileField]?: string } = {};
    // A field the form left out is left as it is; the page's form sends both.
    for (const field of ["displayName", "description"] as const) {
      if (!data.has(field)) continue;
      // A browser sends a textarea's line breaks as CRLF (HTML's form data set construction); the record keeps "\n".
      const value = single(data, field)?.replace(/\r\n?/g, "\n") ?? null;
      if (value === null || value.length > MAX[field]) {
        return fail(400, { error: messageOf(value === null ? "profile.invalid" : "profile.too_long"), field });
      }
      edit[field] = value.trim();
    }
    if (Object.keys(edit).length === 0) return fail(400, { error: messageOf("profile.invalid"), field: null });
    const saved = await services().accounts.editProfile(member.token, edit satisfies ProfileEdit, locals.deadline);
    if (!saved.ok) {
      return fail(ERROR_CODES[saved.code].status, { error: shown(saved, cookies), field: saved.field ?? null });
    }
    return { saved: true };
  },
};
