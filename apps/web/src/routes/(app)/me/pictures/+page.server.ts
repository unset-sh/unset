// GET and POST /me/pictures: the member's pictures, read from their PDS through backend, one per file with the cards
// that show it; keeping a new one privately; and deleting one. A delete always asks first: the first post answers
// `confirming`, and only a post with `confirm=yes` deletes, taking the picture out of every card that shows it.
// Listing and deleting work with no script; adding a picture sends the file first (lib/image-library/upload.ts).
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import type { Refusal } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

/** The gate let only a member through (policy `session: "required"`); anything else is a wiring bug. */
function memberOf(locals: App.Locals): Member {
  if (locals.member === undefined) throw new Error("pictures: reached without a session");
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
  const [pictures, profile] = await Promise.all([
    services().accounts.pictures(member.token, locals.deadline),
    // Only the avatar tile needs the profile; a profile that cannot be read leaves the tile without the picture.
    services()
      .accounts.profile(member.token, locals.deadline)
      .catch(() => null),
  ]);
  return {
    did: member.did,
    pictures: pictures.ok ? pictures.pictures : null,
    // The avatar is the profile record's own file, not a library picture; its tile opens the avatar editor.
    avatar: profile?.ok === true ? (profile.profile.avatar ?? null) : null,
    error: pictures.ok ? null : shown(pictures, cookies),
  };
};

export const actions: Actions = {
  /** Keeps an uploaded picture draft (POST /me/images) privately. */
  add: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const draft = single(await request.formData(), "draft");
    if (draft === null) return fail(400, { error: messageOf("picture.unavailable") });
    const added = await services().accounts.addPicture(member.token, draft, locals.deadline);
    if (!added.ok) return fail(ERROR_CODES[added.code].status, { error: shown(added, cookies) });
    return { added: true };
  },
  delete: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const file = single(form, "file");
    if (file === null) return fail(400, { error: messageOf("pictures.not_found") });
    if (single(form, "confirm") !== "yes") return { confirming: file };
    const deleted = await services().accounts.deletePicture(member.token, file, locals.deadline);
    if (!deleted.ok) return fail(ERROR_CODES[deleted.code].status, { error: shown(deleted, cookies) });
    return { deleted: true };
  },
};
