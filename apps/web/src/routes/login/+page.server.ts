// GET and POST /login: the sign-in form. A
// handle names the account; its server is where the member types their password. lib/server/sign-in does the work.
import { redirect } from "@sveltejs/kit";
import { messageOf, readErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { putCookie, SITE_PATH } from "#lib/server/sign-in/cookies.ts";
import { keepNonce, startSignIn } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ request, url, locals, cookies, setHeaders }) => {
  const error = readErrorParam(url.searchParams);
  // A signed-in visitor has nothing to sign in to, unless a failed sign-in brought them back to read why.
  if (locals.member !== undefined && error === null) redirect(303, "/setup/continue");
  // It gives this browser its nonce, so no cache keeps it.
  setHeaders({ "cache-control": "private, no-store", vary: "Cookie" });
  keepNonce(request, cookies);
  // A page's "Sign in" link names where to come back to; the callback reads it from this cookie.
  const next = url.searchParams.get("next");
  if (next !== null && SITE_PATH.test(next)) putCookie(cookies, "next", next);
  if (error !== null && locals.member !== undefined) {
    // The form starts nothing in a signed-in browser: one browser, one account, and only signing out makes room for
    // another.
    const { did, token } = locals.member;
    const found = await services()
      .accounts.identity(did, token, locals.deadline)
      .catch(() => null);
    return {
      // The page's own words say these two, now that it knows who is signed in.
      error: error === "login.other_account" || error === "login.already_signed_in" ? null : messageOf(error),
      signedInAs: { handle: found?.ok ? found.handle : null },
    };
  }
  return { error: error === null ? null : messageOf(error), signedInAs: null };
};

export const actions = {
  // A signed-in browser goes to its profile, as on GET, and no authorization starts to replace its session.
  default: async ({ request, cookies, locals }) => {
    if (locals.member !== undefined) redirect(303, "/setup/continue");
    return startSignIn(request, cookies, locals.deadline);
  },
} satisfies Actions;
