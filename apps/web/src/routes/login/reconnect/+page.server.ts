// GET and POST /login/reconnect: for a member who is signed in here while their own server has ended unset's access. The
// page asks that server for nothing; its form starts a new grant for the same account, and the callback keeps this
// session. lib/server/sign-in does the work.
import { fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { asRefusal, memberOf, refusalCode } from "#lib/server/route.ts";
import { SITE_PATH } from "#lib/server/sign-in/cookies.ts";
import { single, startReconnect } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ url, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store", vary: "Cookie" });
  const next = url.searchParams.get("next");
  return { next: next !== null && SITE_PATH.test(next) ? next : null };
};

export const actions = {
  default: async ({ request, cookies, locals }) => {
    const next = single(await request.formData(), "next");
    const refused = await startReconnect(request, memberOf(locals), next, cookies, locals.deadline).catch(asRefusal);
    const code = refusalCode(refused, cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code), next });
  },
} satisfies Actions;
