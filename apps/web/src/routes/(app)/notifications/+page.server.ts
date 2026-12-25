// GET and POST /notifications: the inbox, dismissing entries, and marking them read up to the newest one shown, from the
// page's own button or when the bell opens.
import { fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { notificationsOf } from "#lib/server/bell.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";
import { memberOf, shown } from "#lib/server/route.ts";
import { filterOf, isWholeInbox, olderOf, returnTo } from "./query.ts";

const PAGE_LIMIT = 50;
/** An answer to a request that is not the one that waits now, or that no longer waits. */
const REQUEST_CHANGED = "That request has changed or is gone, so nothing was done.";

/** Looking changes nothing: what is read is marked by the member's own "Mark all as read", or by opening the bell. */
export const load: PageServerLoad = async ({ url, locals, cookies }) => {
  const member = memberOf(locals);
  const chosen = url.searchParams.get("n");
  const filter = filterOf(url);
  const older = olderOf(url);
  // Friend requests left in the member's inbox space, read now (flows 5 and 13); null when unreadable.
  // Any failure (a refusal, or no answer at all) shows the page without them and says so, never an error page.
  // A long inbox is read a part at a time; `more` asks for the part after the one the member saw.
  const part = url.searchParams.get("more");
  const asked = services()
    .accounts.inbox(member.token, locals.deadline, part ?? undefined)
    .catch(() => null);
  const listed =
    filter === "requests"
      ? { entries: [], next: null, heldBack: false }
      : notificationsOf(member, locals.deadline, cookies, PAGE_LIMIT, {
          ...(filter === "all" ? {} : { filter }),
          ...(older === null ? {} : { after: older }),
        });
  const [list, requests] = await Promise.all([listed, asked]);
  return {
    inbox: list === null ? null : { entries: list.entries, next: list.next, heldBack: list.heldBack },
    requests: requests?.ok
      ? requests.inbox.requests.map((each) =>
          only(each, "did", "handle", "lastHandle", "displayName", "kind", "createdAt", "newMember", "request"),
        )
      : null,
    part,
    nextPart: requests?.ok ? (requests.inbox.cursor ?? null) : null,
    chosen: chosen !== null && /^[0-9a-f-]{36}$/.test(chosen) ? chosen : null,
    // Compared against the listed requests' `<kind>:<did>`, never used as anything else.
    request: url.searchParams.get("r"),
    filter,
    older,
    selecting: url.searchParams.has("select"),
  };
};

export const actions = {
  /** Approves or denies the one friend request the page showed; the row then shows the outcome. */
  answer: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const did = single(form, "did");
    const answer = single(form, "answer");
    if (
      did === null ||
      !did.startsWith("did:") ||
      single(form, "kind") !== "friend" ||
      (answer !== "approve" && answer !== "deny")
    ) {
      return fail(400, { error: messageOf("http.bad_request") });
    }
    // A page from before requests were named does not say which one it showed, so it answers none.
    const shownRequest = single(form, "request");
    if (shownRequest === null || shownRequest === "") return fail(409, { error: REQUEST_CHANGED, changed: true });
    const approved = answer === "approve";
    const answered = await services().accounts.answer(member.token, did, shownRequest, approved, locals.deadline);
    if (!answered.ok && answered.code === "graph.friendship_changed")
      return fail(ERROR_CODES[answered.code].status, { error: REQUEST_CHANGED, changed: true });
    // A no from an old page: they became friends meanwhile, which it does not end.
    if (!answered.ok && answered.code === "graph.already_friends")
      return fail(ERROR_CODES[answered.code].status, {
        answered: { did, request: shownRequest, approved: false, friends: true },
      });
    if (!answered.ok)
      return fail(ERROR_CODES[answered.code].status, { error: shown(answered, cookies), did, request: shownRequest });
    return { answered: { did, request: shownRequest, approved, ...(answered.waiting && { waiting: true }) } };
  },
  /** Marks everything up to the newest entry shown as read: "Mark all as read", and the bell once it opens. */
  seen: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const upTo = single(await request.formData(), "upTo");
    if (upTo === null) return fail(400, { error: messageOf("http.bad_request") });
    const marked = await services().accounts.markNotificationsSeen(member.token, locals.deadline, upTo);
    if (!marked.ok) return fail(ERROR_CODES[marked.code].status, { error: shown(marked, cookies) });
    return { seen: true };
  },
  dismiss: async ({ request, locals, cookies, url }) => {
    const member = memberOf(locals);
    const id = single(await request.formData(), "id");
    if (id === null) return fail(400, { error: messageOf("http.bad_request") });
    const dismissed = await services().accounts.dismissNotifications(member.token, locals.deadline, [id]);
    if (!dismissed.ok) return fail(ERROR_CODES[dismissed.code].status, { error: shown(dismissed, cookies) });
    redirect(303, returnTo(url));
  },
  dismissSelected: async ({ request, locals, cookies, url }) => {
    const member = memberOf(locals);
    const ids = (await request.formData()).getAll("id").filter((value): value is string => typeof value === "string");
    if (ids.length === 0) redirect(303, returnTo(url));
    const dismissed = await services().accounts.dismissNotifications(member.token, locals.deadline, ids);
    if (!dismissed.ok) return fail(ERROR_CODES[dismissed.code].status, { error: shown(dismissed, cookies) });
    redirect(303, returnTo(url));
  },
  dismissAll: async ({ request, locals, cookies, url }) => {
    const member = memberOf(locals);
    const upTo = single(await request.formData(), "upTo");
    // A filtered or older page shows a part of the inbox, and this deletes all of it.
    if (upTo === null || !isWholeInbox(filterOf(url), olderOf(url)))
      return fail(400, { error: messageOf("http.bad_request") });
    const dismissed = await services().accounts.dismissNotificationsUpTo(member.token, locals.deadline, upTo);
    if (!dismissed.ok) return fail(ERROR_CODES[dismissed.code].status, { error: shown(dismissed, cookies) });
    redirect(303, returnTo(url));
  },
} satisfies Actions;
