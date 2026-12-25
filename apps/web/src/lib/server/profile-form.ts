// The profile form of Settings › Profile and of setup: the member's profile as it is shown, and their display name and
// description, read from the post once and saved to their PDS record through backend.
import { type RequestEvent, fail } from "@sveltejs/kit";
import { PROFILE_LIMITS, profileFieldProblem, withinProfileLimit } from "#lib/profile-limits.ts";
import { AppError, ERROR_CODES, isUnanswered, messageOf } from "#lib/errors/index.ts";
import { plainLines } from "#lib/profile/opened-words.ts";
import type { ProfileEdit, ProfileField } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { openedProfile } from "#lib/server/opened-profile.ts";
import { memberOf, shown } from "#lib/server/route.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";

const LABELS = { displayName: "Display name", description: "Description" } as const;

/** What the form shows; null, with the reason, when the profile could not be read. */
export async function readProfileForm({
  request,
  locals,
  cookies,
}: Pick<RequestEvent, "request" | "locals" | "cookies">) {
  const member = memberOf(locals);
  try {
    const read = await services().accounts.profile(member.token, locals.deadline);
    if (!read.ok) return { profile: null, error: shown(read, cookies) };
    return { profile: only(read.profile, "did", "cid", "handle", "displayName", "description", "avatar"), error: null };
  } catch (cause) {
    // A failed read after an action must not replace the draft with Kit's error page; only backend unavailability is recoverable.
    if (request.method !== "POST" || !(cause instanceof AppError) || cause.code !== "service.unavailable") throw cause;
    return { profile: null, error: messageOf(cause.code) };
  }
}

/**
 * Saves the fields the member changed. `nameRequired` refuses a form without exactly one name that is not blank;
 * without it a member may clear their name, or send one field alone.
 */
export async function saveProfileForm(
  { request, locals, cookies }: Pick<RequestEvent, "request" | "locals" | "cookies">,
  { nameRequired }: { readonly nameRequired: boolean },
) {
  const member = memberOf(locals);
  const data = await request.formData();
  const fields = ["displayName", "description"] as const;
  // Every refusal answers what the form was opened on, so the page never takes a newer profile for it unsaid.
  const opened = openedProfile(data);
  const values: { -readonly [F in ProfileField]?: string } = {};
  // Both fields are read before refusing either, so the member can correct one without losing the other.
  for (const field of fields) {
    const value = single(data, field);
    if (value !== null) values[field] = plainLines(value);
  }
  if (nameRequired && (values.displayName ?? "").trim() === "")
    return fail(400, { error: "Enter a display name.", field: "displayName" as const, values, opened });
  const edit: { -readonly [F in ProfileField]?: string } = {};
  // Every field refused is named, with its limit, so the member can correct them all in one go.
  const refused: { -readonly [F in ProfileField]?: string } = {};
  // Only changed fields are sent (not `<name>Was`), so a stale tab cannot put back a value it did not touch.
  for (const field of fields) {
    if (!data.has(field)) continue;
    const value = values[field];
    const was = single(data, `${field}Was`);
    if (value !== undefined && was !== null && plainLines(was) === value.trim()) continue;
    if (value === undefined) refused[field] = messageOf("profile.invalid");
    else if (!withinProfileLimit(field, value.trim()))
      refused[field] = `${LABELS[field]} is too long. Use up to ${PROFILE_LIMITS[field].graphemes} characters.`;
    else edit[field] = value.trim();
  }
  const first = fields.find((field) => refused[field] !== undefined);
  if (first !== undefined) return fail(400, { error: refused[first], field: first, refused, values, opened });
  if (Object.keys(edit).length === 0) {
    return fields.some((field) => data.has(field))
      ? { saved: true }
      : fail(400, { error: messageOf("profile.invalid"), field: null, values, opened });
  }
  try {
    // A form that names no version, as one from an older page, is refused as one over an older version is.
    const saved =
      opened.cid === null
        ? { ok: false as const, code: "profile.conflict" as const }
        : await services().accounts.editProfile(
            member.token,
            { ...(edit satisfies ProfileEdit), cid: opened.cid },
            locals.deadline,
          );
    if (!saved.ok && saved.code === "profile.conflict") {
      const now = await services()
        .accounts.profile(member.token, locals.deadline)
        .catch(() => null);
      return fail(409, {
        error: "Your profile changed somewhere else since you opened it, so nothing was saved.",
        field: null,
        // Only what the member changed: a field they left alone shows what it has now.
        values: Object.fromEntries(fields.filter((field) => field in edit).map((field) => [field, values[field]])),
        ...(now?.ok === true ? { current: now.profile } : { opened }),
      });
    }
    if (!saved.ok) {
      return fail(ERROR_CODES[saved.code].status, {
        error:
          (saved.field === "displayName" || saved.field === "description") &&
          (saved.code === "profile.too_long" || saved.code === "profile.invalid")
            ? profileFieldProblem(saved.field, saved.code === "profile.too_long")
            : shown(saved, cookies),
        field: saved.field ?? null,
        values,
        opened,
      });
    }
    return { saved: true };
  } catch (cause) {
    // Availability errors keep the draft.
    if (!isUnanswered(cause)) throw cause;
    return fail(cause.status, { error: messageOf(cause.code), field: null, values, opened });
  }
}
