// GET /home: for a member, what setup still asks of them (#lib/setup/steps.ts `reminder`) and their profile, which names
// their page card. Home is open to visitors, so a backend that cannot answer leaves that part out rather than the page.
// POST ?/hidePasskey: the passkey reminder's "Don't remind me", kept in this browser's `__Host-quiet` cookie. A plain
// form, so it works with no script; a passkey can still be added in Settings › Security.
import { fail } from "@sveltejs/kit";
import { cookieValue, putCookie } from "#lib/server/sign-in/cookies.ts";
import { savedSetup } from "#lib/server/setup.ts";
import { services } from "#lib/server/compose.ts";
import { reminder, steps } from "#lib/setup/steps.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies, request }) => {
  if (locals.member === undefined) return { reminder: null, profile: null };
  const [read, own] = await Promise.all([
    savedSetup(locals, cookies).catch(() => null),
    services()
      .accounts.profile(locals.member.token, locals.deadline)
      .catch(() => null),
  ]);
  const hidden = {
    passkey: cookieValue(request.headers.get("cookie"), "quiet") === "passkey",
  };
  return {
    reminder: read?.ok === true ? reminder(steps(read.saved), hidden) : null,
    profile: own?.ok === true ? own.profile : null,
  };
};

export const actions: Actions = {
  hidePasskey: ({ locals, cookies }) => {
    if (locals.member === undefined) return fail(401);
    putCookie(cookies, "quiet", "passkey");
    return { hidden: "passkey" as const };
  },
};
