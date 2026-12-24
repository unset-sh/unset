// GET /home: for a member, what setup still asks of them (#lib/setup/steps.ts `reminder`) and their profile, which names
// their page card. Home is open to visitors, so a backend that cannot answer leaves that part out rather than the page.
// POST ?/hidePasskey: the passkey reminder's "Don't remind me", kept in this browser's `__Host-quiet` cookie. A plain
// form, so it works with no script; a passkey can still be added in Settings › Security.
// POST ?/hideStarters: "Hide this" on the "Get started" card, kept in the `__Host-started` cookie the same way.
// POST ?/takeBreak and ?/endBreak: "Take a break" (#lib/focus/break.ts), its end kept in `__Host-break`.
import { fail } from "@sveltejs/kit";
import { only } from "#lib/server/only.ts";
import { cookieValue, dropCookie, putCookie } from "#lib/server/sign-in/cookies.ts";
import { savedSetup } from "#lib/server/setup.ts";
import { services } from "#lib/server/compose.ts";
import { reminder, steps } from "#lib/setup/steps.ts";
import { starters } from "#lib/home/starters.ts";
import { breakEnd } from "#lib/focus/break.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies, request }) => {
  if (locals.member === undefined) return { reminder: null, profile: null, starters: null };
  const header = request.headers.get("cookie");
  const startersHidden = cookieValue(header, "started") === "hidden";
  const { accounts } = services();
  // Read once, for the page's own card and for what setup still asks.
  const reading = accounts.profile(locals.member.token, locals.deadline);
  const [read, own, cards] = await Promise.all([
    savedSetup(locals, cookies, { profile: reading }).catch(() => null),
    reading.catch(() => null),
    startersHidden ? null : accounts.ownCards(locals.member.token, locals.deadline).catch(() => null),
  ]);
  const hidden = { passkey: cookieValue(header, "quiet") === "passkey" };
  const profile = own?.ok === true ? own.profile : null;
  return {
    reminder: read?.ok === true ? reminder(steps(read.saved), hidden) : null,
    profile: profile === null ? null : only(profile, "handle", "displayName", "avatar"),
    starters: startersHidden ? null : starters({ profile, cards: cards?.ok === true ? cards.cards.length : null }),
  };
};

export const actions = {
  hidePasskey: ({ locals, cookies }) => {
    if (locals.member === undefined) return fail(401);
    putCookie(cookies, "quiet", "passkey");
    return { hidden: "passkey" as const };
  },
  hideStarters: ({ locals, cookies }) => {
    if (locals.member === undefined) return fail(401);
    putCookie(cookies, "started", "hidden");
    return { hidden: "starters" as const };
  },
  takeBreak: async ({ locals, cookies, request }) => {
    if (locals.member === undefined) return fail(401);
    const end = breakEnd(Number((await request.formData()).get("days")), Date.now());
    if (end === null) return fail(400);
    putCookie(cookies, "break", end);
    return { break: "taken" as const };
  },
  endBreak: ({ locals, cookies }) => {
    if (locals.member === undefined) return fail(401);
    dropCookie(cookies, "break");
    return { break: "ended" as const };
  },
} satisfies Actions;
