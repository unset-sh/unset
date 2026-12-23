// The bookmark button's server side, shared by every page that shows one: whether the member saved the page, and the
// form action that saves it or removes it. Signed out, or when the read fails, the page shows no button.
import { fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { pageSubject } from "#lib/bookmarks/subject.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { services } from "#lib/server/compose.ts";
import { refusalCode } from "#lib/server/route.ts";
import type { Cookies } from "@sveltejs/kit";

/** The member's bookmark of `subject`: its key, "" when not saved, or null when it could not be read. */
export async function bookmarkOf(member: Member | undefined, subject: string, deadline: AbortSignal) {
  if (member === undefined) return null;
  try {
    const read = await services().accounts.bookmarks(member.token, { subject }, deadline);
    return read.ok ? (read.bookmarks[0]?.key ?? "") : null;
  } catch {
    return null;
  }
}

/** `?/bookmark`: saves `subject`, or with `key` removes that bookmark. */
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
  const subject = text(form, "subject");
  const key = text(form, "key");
  if (subject === null || !subject.startsWith("at://"))
    return fail(400, { error: messageOf("http.bad_request"), kind: "bookmark" as const });
  const accounts = services().accounts;
  const done =
    key === null || key === ""
      ? await accounts.addBookmark(member.token, subject, locals.deadline)
      : await accounts.removeBookmark(member.token, key, locals.deadline);
  if (!done.ok) {
    const code = refusalCode(done, cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code), kind: "bookmark" as const });
  }
  return { kind: "bookmark" as const, subject, bookmarked: "key" in done ? done.key : "" };
}

/**
 * What the member saved of `owner`'s page, from one read: the key of the page's own bookmark, "" when there is none, and
 * of each saved card's by the card's record key. Null for both when the bookmarks cannot be read.
 */
export async function savedFromPage(member: Member | undefined, owner: string, deadline: AbortSignal) {
  const unread = { page: null, cards: null };
  if (member === undefined) return unread;
  try {
    const read = await services().accounts.bookmarks(member.token, { owner }, deadline);
    if (!read.ok) return unread;
    return {
      page: read.bookmarks.find((saved) => saved.subject === pageSubject(owner))?.key ?? "",
      cards: Object.fromEntries(
        read.bookmarks.flatMap((saved) =>
          saved.rkey === undefined || saved.kind !== "card" ? [] : [[saved.rkey, saved.key]],
        ),
      ),
    };
  } catch {
    return unread;
  }
}

/** The form's one text value under `name`, else null. */
function text(form: FormData, name: string): string | null {
  const values = form.getAll(name);
  return values.length === 1 && typeof values[0] === "string" ? values[0] : null;
}
