// GET and POST /me/bookmarks: what the member saved (pages, communities, cards, records, links), read from their private
// space newest first, thirty at a time (?cursor=), with a plain form to remove each.
import { error, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { memberOf, refusalCode } from "#lib/server/route.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies, url }) => {
  const given = url.searchParams.get("cursor");
  const cursor = given !== null && /^[A-Za-z0-9_-]{1,800}$/.test(given) ? given : null;
  const read = await services().accounts.bookmarks(
    memberOf(locals).token,
    cursor === null ? {} : { cursor },
    locals.deadline,
  );
  if (read.ok)
    return {
      bookmarks: read.bookmarks.map((each) =>
        only(each, "key", "kind", "protected", "subject", "did", "rkey", "createdAt", "owner"),
      ),
      cursor,
      next: read.cursor ?? null,
      paged: given !== null,
    };
  const code = refusalCode(read, cookies);
  error(ERROR_CODES[code].status, code);
};

export const actions = {
  remove: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const subject = text(form, "subject");
    if (subject === null || subject === "" || subject.length > 8192)
      return fail(400, { error: messageOf("http.bad_request") });
    const done = await services().accounts.removeBookmark(member.token, subject, locals.deadline);
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, { error: messageOf(code) });
    }
    return { removed: "Removed from your bookmarks." };
  },
} satisfies Actions;

/** The form's one text value under `name`, else null. */
function text(form: FormData, name: string): string | null {
  const values = form.getAll(name);
  return values.length === 1 && typeof values[0] === "string" ? values[0] : null;
}
