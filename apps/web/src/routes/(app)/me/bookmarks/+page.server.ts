// GET and POST /me/bookmarks: the pages, communities and cards the member saved, read from their private space
// newest first, thirty at a time (?cursor=), with a plain form to remove each.
import { error, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { memberOf, refusalCode } from "#lib/server/route.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies, url }) => {
  const cursor = url.searchParams.get("cursor");
  const read = await services().accounts.bookmarks(
    memberOf(locals).token,
    cursor !== null && /^[0-9]{1,8}$/.test(cursor) ? { cursor } : {},
    locals.deadline,
  );
  if (read.ok) return { bookmarks: read.bookmarks, next: read.cursor ?? null, paged: cursor !== null };
  const code = refusalCode(read, cookies);
  error(ERROR_CODES[code].status, code);
};

export const actions: Actions = {
  remove: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const key = text(form, "key");
    const name = text(form, "name");
    if (key === null || !/^[a-z2-7]{32}$/.test(key)) return fail(400, { error: messageOf("http.bad_request") });
    const done = await services().accounts.removeBookmark(member.token, key, locals.deadline);
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, { error: messageOf(code) });
    }
    return {
      removed: `${name === null || name === "" ? "That bookmark" : name.slice(0, 200)} is out of your bookmarks.`,
    };
  },
};

/** The form's one text value under `name`, else null. */
function text(form: FormData, name: string): string | null {
  const values = form.getAll(name);
  return values.length === 1 && typeof values[0] === "string" ? values[0] : null;
}
