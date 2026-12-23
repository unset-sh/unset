// The bookmark button's server side, shared by every page that shows one: whether the member saved what it names, and
// the form action that saves or removes it. Signed out, or when the read fails, the page shows no button.
import { fail, redirect } from "@sveltejs/kit";
import type { BookmarkState } from "#lib/bookmarks/subject.ts";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { newRecordKey } from "#lib/record-key.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { services } from "#lib/server/compose.ts";
import { refusalCode } from "#lib/server/route.ts";
import type { Cookies } from "@sveltejs/kit";

const stateOf = (saved: boolean): BookmarkState => ({ saved, key: newRecordKey() });

/** The state of the button for `subject`, or null when signed out or the bookmarks could not be read. */
export async function bookmarkOf(member: Member | undefined, subject: string, deadline: AbortSignal) {
  if (member === undefined) return null;
  try {
    const read = await services().accounts.bookmarks(member.token, { subject }, deadline);
    return read.ok ? stateOf(read.bookmarks.length > 0) : null;
  } catch {
    return null;
  }
}

/**
 * The buttons of `owner`'s page: the state of each of `subjects`, by subject; and `opened`, the address the member's
 * bookmark `key` names there, null when they have no such bookmark. Null when signed out or the read failed.
 */
export async function pageBookmarksOf(
  member: Member | undefined,
  owner: string,
  subjects: readonly string[],
  key: string | null,
  deadline: AbortSignal,
) {
  if (member === undefined) return null;
  try {
    const read = await services().accounts.bookmarks(member.token, { owner }, deadline);
    if (!read.ok) return null;
    const saved = new Set(read.bookmarks.map((bookmark) => bookmark.subject));
    return {
      states: Object.fromEntries(subjects.map((subject) => [subject, stateOf(saved.has(subject))])),
      opened: read.bookmarks.find((bookmark) => bookmark.key === key)?.subject ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * `?/bookmark`: saves `subject` under `key`, or with `remove` removes it. A refusal answers the key too, so the button
 * drawn next sends the same one.
 */
export async function bookmarkAction({
  request,
  locals,
  cookies,
}: {
  request: Request;
  locals: App.Locals;
  cookies: Cookies;
}) {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const form = await request.formData();
  const [subject, key] = [text(form, "subject"), text(form, "key")];
  if (subject === null || key === null || !/^at:(?:\/\/|space\/)/.test(subject))
    return fail(400, { error: messageOf("http.bad_request"), kind: "bookmark" as const });
  const accounts = services().accounts;
  const removing = form.has("remove");
  const done = removing
    ? await accounts.removeBookmark(member.token, subject, locals.deadline)
    : await accounts.addBookmark(member.token, { subject, key }, locals.deadline);
  if (!done.ok) {
    const code = refusalCode(done, cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code), kind: "bookmark" as const, subject, key });
  }
  return { kind: "bookmark" as const, subject, key, bookmarked: !removing };
}

/** The form's one text value under `name`, else null. */
function text(form: FormData, name: string): string | null {
  const values = form.getAll(name);
  return values.length === 1 && typeof values[0] === "string" ? values[0] : null;
}
