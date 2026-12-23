// The bookmark button's server side, shared by every page that shows one: whether the member saved what it names, and
// the form action that saves or removes it. Signed out, or when the read fails, the page shows no button.
import { fail, redirect } from "@sveltejs/kit";
import type { BookmarkState, SeenRecord } from "#lib/bookmarks/subject.ts";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { newRecordKey } from "#lib/record-key.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { services } from "#lib/server/compose.ts";
import { refusalCode } from "#lib/server/route.ts";
import type { Cookies } from "@sveltejs/kit";

const stateOf = (found: { readonly records: readonly SeenRecord[] } | undefined): BookmarkState => ({
  saved: found !== undefined,
  key: newRecordKey(),
  records: found?.records ?? [],
});

/** The state of the button for `subject`, or null when signed out or the bookmarks could not be read. */
export async function bookmarkOf(member: Member | undefined, subject: string, deadline: AbortSignal) {
  if (member === undefined) return null;
  try {
    const read = await services().accounts.bookmarks(member.token, { subject }, deadline);
    return read.ok ? stateOf(read.bookmarks[0]) : null;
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
    const saved = new Map(read.bookmarks.map((bookmark) => [bookmark.subject, bookmark]));
    return {
      states: Object.fromEntries(subjects.map((subject) => [subject, stateOf(saved.get(subject))])),
      opened: read.bookmarks.find((bookmark) => bookmark.key === key)?.subject ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * `?/bookmark`: saves `subject` under `key`, or with `remove` removes the records the form names. A refusal answers the
 * key too, so the button drawn next sends the same one; after a removal the next save is a new one, with a new key.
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
  const refused = (done: Parameters<typeof refusalCode>[0]) => {
    const code = refusalCode(done, cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code), kind: "bookmark" as const, subject, key });
  };
  if (form.has("remove")) {
    const records = recordsOf(form);
    if (records === null) return fail(400, { error: messageOf("http.bad_request"), kind: "bookmark" as const });
    const removed = await accounts.removeBookmark(member.token, records, locals.deadline);
    if (!removed.ok) return refused(removed);
    return { kind: "bookmark" as const, subject, key: newRecordKey(), bookmarked: false, records: [] };
  }
  const saved = await accounts.addBookmark(member.token, { subject, key }, locals.deadline);
  if (!saved.ok) return refused(saved);
  return { kind: "bookmark" as const, subject, key, bookmarked: true, records: saved.records };
}

/** The records a removal's form names (`recordField`), at least one; null when a field is none. */
export function recordsOf(form: FormData): readonly SeenRecord[] | null {
  const records = form.getAll("record").map((field) => {
    const [, key, version] = (typeof field === "string" && /^(\S{1,512}) (\S{1,256})$/.exec(field)) || [];
    return key === undefined || version === undefined ? null : { key, version };
  });
  return records.length > 0 && records.every((record) => record !== null) ? records : null;
}

/** The form's one text value under `name`, else null. */
function text(form: FormData, name: string): string | null {
  const values = form.getAll(name);
  return values.length === 1 && typeof values[0] === "string" ? values[0] : null;
}
