// GET /communities/new: the form to found a community. Its action makes the community's account, with the member as
// owner, and goes to its page.
import { fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Actions } from "./$types";

export const actions: Actions = {
  default: async ({ request, locals, cookies }) => {
    const member = locals.member;
    if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
    const form = await request.formData();
    const name = String(form.get("name") ?? "").trim();
    const handle = String(form.get("handle") ?? "")
      .trim()
      .toLowerCase();
    const founded = await services().accounts.foundCommunity(member.token, name, handle, locals.deadline);
    if (!founded.ok) {
      if (founded.sessionEnded) {
        dropCookie(cookies, "session");
        redirect(303, withErrorParam("/login", founded.code));
      }
      return fail(ERROR_CODES[founded.code].status, { error: messageOf(founded.code), name, handle });
    }
    redirect(303, `/@${founded.handle}`);
  },
};
