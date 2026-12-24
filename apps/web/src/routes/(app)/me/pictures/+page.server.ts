// GET and POST /me/pictures: the member's pictures from their PDS, one per file with the cards that show it; keeping a
// new one privately; deleting one, or showing it again while that is not done. A delete first answers `confirming`; only `confirm=yes` deletes.
import { fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";
import { memberOf, refusalCode, shown } from "#lib/server/route.ts";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = memberOf(locals);
  const [pictures, profile] = await Promise.all([
    services().accounts.pictures(member.token, locals.deadline),
    // Only the avatar tile needs the profile; a profile that cannot be read leaves the tile without the picture.
    services()
      .accounts.profile(member.token, locals.deadline)
      .catch(() => null),
  ]);
  if (!pictures.ok) refusalCode(pictures, cookies);
  return {
    did: member.did,
    pictures: pictures.ok
      ? pictures.pictures.map((each) =>
          only(each, "file", "width", "height", "createdAt", "records", "uses", "private", "deleting", "stays"),
        )
      : null,
    // The avatar is the profile record's own file, not a library picture; its tile opens the avatar editor.
    avatar: profile?.ok === true ? (profile.profile.avatar ?? null) : null,
    /** The version of the profile the avatar is read from; absent when it could not be read, so a save shows it first. */
    profileCid: profile?.ok === true ? profile.profile.cid : undefined,
  };
};

export const actions = {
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
    const records = form.getAll("record").filter((record) => typeof record === "string");
    const deleted = await services().accounts.deletePicture(member.token, file, records, locals.deadline);
    if (!deleted.ok) return fail(ERROR_CODES[deleted.code].status, { error: shown(deleted, cookies) });
    return deleted.held === undefined ? { deleted: true } : { held: only(deleted.held, "again", "reason"), file };
  },
  /** Shows a picture again whose deletion is not done. */
  keep: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const file = single(await request.formData(), "file");
    if (file === null) return fail(400, { error: messageOf("pictures.not_found") });
    const kept = await services().accounts.keepPicture(member.token, file, locals.deadline);
    if (!kept.ok) return fail(ERROR_CODES[kept.code].status, { error: shown(kept, cookies) });
    return { kept: true };
  },
} satisfies Actions;
