// GET and POST /settings/profile: the member's DID, handle, display name and description, and a form to change them. Backend reads and
// writes the member's own record on their PDS; a session that has ended sends the member to sign in again.
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { AppError, ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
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

export const load: PageServerLoad = async ({ request, locals, cookies }) => {
  const member = memberOf(locals);
  try {
    const read = await services().accounts.profile(member.token, locals.deadline);
    if (!read.ok) return { profile: null, error: shown(read, cookies) };
    return { profile: read.profile, error: null };
  } catch (cause) {
    // A failed post-action read must not replace the action's draft with Kit's error page. A standalone GET and
    // unexpected failures keep their existing error handling; only expected backend unavailability is recoverable.
    if (request.method !== "POST" || !(cause instanceof AppError) || cause.code !== "service.unavailable") throw cause;
    return { profile: null, error: messageOf(cause.code) };
  }
};

export const actions: Actions = {
  default: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const data = await request.formData();
    const fields = ["displayName", "description"] as const;
    const values: { -readonly [F in ProfileField]?: string } = {};
    // The route's body limit bounds these drafts, including values too long for backend. Read both before refusing
    // either, so the member can correct one without losing the other. Ambiguous or non-text fields are not echoed.
    for (const field of fields) {
      const value = single(data, field);
      if (value !== null) values[field] = value.replace(/\r\n?/g, "\n");
    }
    const edit: { -readonly [F in ProfileField]?: string } = {};
    // A field the form left out is left as it is; the page's form sends both.
    for (const field of fields) {
      if (!data.has(field)) continue;
      const value = values[field];
      if (value === undefined || value.length > MAX[field]) {
        return fail(400, {
          error: messageOf(value === undefined ? "profile.invalid" : "profile.too_long"),
          field,
          values,
        });
      }
      edit[field] = value.trim();
    }
    if (Object.keys(edit).length === 0) return fail(400, { error: messageOf("profile.invalid"), field: null, values });
    try {
      const saved = await services().accounts.editProfile(member.token, edit satisfies ProfileEdit, locals.deadline);
      if (!saved.ok) {
        return fail(ERROR_CODES[saved.code].status, {
          error: shown(saved, cookies),
          field: saved.field ?? null,
          values,
        });
      }
      return { saved: true };
    } catch (cause) {
      // Transport and malformed-response failures are expected availability errors, not a reason to lose a draft.
      if (!(cause instanceof AppError) || cause.code !== "service.unavailable") throw cause;
      return fail(cause.status, { error: messageOf(cause.code), field: null, values });
    }
  },
};
