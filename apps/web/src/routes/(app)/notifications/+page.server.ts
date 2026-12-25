// GET and POST /notifications: the inbox, dismissing entries, and marking the bell's list seen.
// A visit marks the listed entries seen and hands the shell's bell the marked list, unless another site sent the browser. These posts dismiss, or mark seen
// when the bell opens.
import { fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { bellOf, notificationsOf } from "#lib/server/bell.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";
import { memberOf, refusalCode, shown } from "#lib/server/route.ts";
import { returnTo, sinceOf } from "./query.ts";

const PAGE_LIMIT = 50;
/** An answer to a request that is not the one that waits now, or that no longer waits. */
const REQUEST_CHANGED = "That request has changed or is gone, so nothing was done.";

export const load: PageServerLoad = async ({ url, request, locals, cookies }) => {
  const member = memberOf(locals);
  const chosen = url.searchParams.get("n");
  // Friend requests left in the member's inbox space, read now (flows 5 and 13); null when unreadable.
  // Any failure (a refusal, or no answer at all) shows the page without them and says so, never an error page.
  // A long inbox is read a part at a time; `more` asks for the part after the one the member saw.
  const part = url.searchParams.get("more");
  const asked = services()
    .accounts.inbox(member.token, locals.deadline, part ?? undefined)
    .catch(() => null);
  const [list, requests] = await Promise.all([notificationsOf(member, locals.deadline, cookies, PAGE_LIMIT), asked]);
  // The page keeps what was unseen before this visit marked it, for its Unread filter; the bell shows the marks.
  let bell = list === null ? undefined : bellOf(list);
  const newest = list?.entries[0];
  // Another site can start this navigation and drop it before the page shows, so one it began marks nothing. Fetch
  // Metadata: https://www.w3.org/TR/fetch-metadata/#sec-fetch-site-header. A browser that sends none is believed.
  const site = request.headers.get("sec-fetch-site") ?? "none";
  if (list !== null && newest !== undefined && (site === "none" || site === "same-origin")) {
    const marked = await services().accounts.markNotificationsSeen(member.token, locals.deadline, newest.id);
    if (!marked.ok) refusalCode(marked, cookies);
    // What waits was not shown, so the bell keeps its count until it is.
    else if (!list.heldBack)
      bell = bellOf({ ...list, entries: list.entries.map((entry) => ({ ...entry, seen: true })), count: 0 });
  }
  return {
    inbox: list === null ? null : { entries: list.entries, more: list.more, heldBack: list.heldBack, error: null },
    ...(bell === undefined ? {} : { bell }),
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
    filter: url.searchParams.get("f"),
    since: sinceOf(url.searchParams.get("u")),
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
  /** The bell opened: mark what it showed seen, and stay on the page the member is on. */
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
    if (upTo === null) return fail(400, { error: messageOf("http.bad_request") });
    const dismissed = await services().accounts.dismissNotificationsUpTo(member.token, locals.deadline, upTo);
    if (!dismissed.ok) return fail(ERROR_CODES[dismissed.code].status, { error: shown(dismissed, cookies) });
    redirect(303, returnTo(url));
  },
} satisfies Actions;
