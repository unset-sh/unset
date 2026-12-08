// GET and POST /settings/profile: the member's DID, handle, display name and description, and a form to change them. Backend reads and
// writes the member's own record on their PDS; a session that has ended sends the member to sign in again.
import { fail } from "@sveltejs/kit";
import { PROFILE_LIMITS, profileFieldProblem, withinProfileLimit } from "#lib/profile-limits.ts";
import { AppError, ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import type { ProfileEdit, ProfileField } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";
import { memberOf, shown } from "#lib/server/route.ts";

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

const LABELS = { displayName: "Display name", description: "Description" } as const;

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
    // Every field refused is named, with its limit, so the member can correct them all in one go.
    const refused: { -readonly [F in ProfileField]?: string } = {};
    // Only what the member changed is sent: a field left out, or still the `<name>Was` it was rendered with, is left as
    // the record holds it, so a tab open while another saved cannot put back a value it did not touch.
    for (const field of fields) {
      if (!data.has(field)) continue;
      const value = values[field];
      if (value !== undefined && single(data, `${field}Was`) === value.trim()) continue;
      if (value === undefined) refused[field] = messageOf("profile.invalid");
      else if (!withinProfileLimit(field, value.trim()))
        refused[field] = `${LABELS[field]} is too long. Use up to ${PROFILE_LIMITS[field].graphemes} characters.`;
      else edit[field] = value.trim();
    }
    const first = fields.find((field) => refused[field] !== undefined);
    if (first !== undefined) return fail(400, { error: refused[first], field: first, refused, values });
    if (Object.keys(edit).length === 0) {
      return fields.some((field) => data.has(field))
        ? { saved: true }
        : fail(400, { error: messageOf("profile.invalid"), field: null, values });
    }
    try {
      const saved = await services().accounts.editProfile(member.token, edit satisfies ProfileEdit, locals.deadline);
      if (!saved.ok) {
        return fail(ERROR_CODES[saved.code].status, {
          error:
            (saved.field === "displayName" || saved.field === "description") &&
            (saved.code === "profile.too_long" || saved.code === "profile.invalid")
              ? profileFieldProblem(saved.field, saved.code === "profile.too_long")
              : shown(saved, cookies),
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
