// GET and POST /notifications: the inbox, dismissing entries, and marking the bell's list seen.
// A visit marks the page's list seen in the layout load. These posts dismiss, or mark seen when the bell opens.
import { type Cookies, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import type { Refusal } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

function memberOf(locals: App.Locals): Member {
  if (locals.member === undefined) throw new Error("notifications: reached without a session");
  return locals.member;
}

function shown(refusal: Refusal, cookies: Cookies): string {
  if (refusal.sessionEnded) {
    dropCookie(cookies, "session");
    redirect(303, withErrorParam("/login", refusal.code));
  }
  return messageOf(refusal.code);
}

export const load: PageServerLoad = async ({ parent, url, locals }) => {
  const data = await parent();
  const chosen = url.searchParams.get("n");
  // Follow and friend requests left in the member's inbox space, read now (flows 5 and 13); null when unreadable.
  // Any failure (a refusal, or no answer at all) shows the page without them and says so, never an error page.
  const requests = await services()
    .accounts.inbox(memberOf(locals).token, locals.deadline)
    .catch(() => null);
  return {
    inbox: data.inbox,
    requests: requests?.ok ? requests.inbox.requests : null,
    chosen: chosen !== null && /^[0-9a-f-]{36}$/.test(chosen) ? chosen : null,
  };
};

const home = "/notifications";

export const actions: Actions = {
  /** Approves or denies one follow or friend request; the row then shows the outcome. */
  answer: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const did = single(form, "did");
    const kind = single(form, "kind");
    const answer = single(form, "answer");
    if (
      did === null ||
      !did.startsWith("did:") ||
      (kind !== "follow" && kind !== "friend") ||
      (answer !== "approve" && answer !== "deny")
    ) {
      return fail(400, { error: messageOf("http.bad_request") });
    }
    const answered = await services().accounts.answer(member.token, did, kind, answer === "approve", locals.deadline);
    if (!answered.ok) return fail(ERROR_CODES[answered.code].status, { error: shown(answered, cookies) });
    return { answered: { did, kind, approved: answer === "approve" } };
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
  dismiss: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const id = single(await request.formData(), "id");
    if (id === null) return fail(400, { error: messageOf("http.bad_request") });
    const dismissed = await services().accounts.dismissNotifications(member.token, locals.deadline, [id]);
    if (!dismissed.ok) return fail(ERROR_CODES[dismissed.code].status, { error: shown(dismissed, cookies) });
    redirect(303, home);
  },
  dismissSelected: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const ids = (await request.formData()).getAll("id").filter((value): value is string => typeof value === "string");
    if (ids.length === 0) redirect(303, home);
    const dismissed = await services().accounts.dismissNotifications(member.token, locals.deadline, ids);
    if (!dismissed.ok) return fail(ERROR_CODES[dismissed.code].status, { error: shown(dismissed, cookies) });
    redirect(303, home);
  },
  dismissAll: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const upTo = single(await request.formData(), "upTo");
    if (upTo === null) return fail(400, { error: messageOf("http.bad_request") });
    const dismissed = await services().accounts.dismissNotificationsUpTo(member.token, locals.deadline, upTo);
    if (!dismissed.ok) return fail(ERROR_CODES[dismissed.code].status, { error: shown(dismissed, cookies) });
    redirect(303, home);
  },
};
