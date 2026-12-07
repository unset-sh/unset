// GET and POST /settings/plugins: the plugins Core offers, what the member installed, and plain forms to install one
// with the permissions they tick, or remove it. A session that has ended sends the member to sign in again.
import { error, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Actions, PageServerLoad } from "./$types";

const NAME = /^[a-z][a-z0-9-]{1,39}$/;

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = locals.member;
  if (member === undefined) throw new Error("plugins: reached without a session");
  const read = await services().accounts.plugins(member.token, locals.deadline);
  if (read.ok) return { plugins: read.plugins };
  if (read.sessionEnded) {
    dropCookie(cookies, "session");
    redirect(303, withErrorParam("/login", read.code));
  }
  error(ERROR_CODES[read.code].status, read.code);
};

export const actions: Actions = {
  /** Installs the plugin with exactly the permissions ticked, or changes them. */
  install: async ({ request, locals, cookies }) => {
    const member = locals.member;
    if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
    const form = await request.formData();
    const name = form.get("name");
    const operations = form.getAll("operation").filter((o): o is string => typeof o === "string");
    if (typeof name !== "string" || !NAME.test(name)) return fail(400, { error: messageOf("http.bad_request") });
    const done = await services().accounts.installPlugin(member.token, name, operations, locals.deadline);
    if (!done.ok) {
      if (done.sessionEnded) {
        dropCookie(cookies, "session");
        redirect(303, withErrorParam("/login", done.code));
      }
      return fail(ERROR_CODES[done.code].status, { error: messageOf(done.code) });
    }
    return { done: "Saved." };
  },
  remove: async ({ request, locals, cookies }) => {
    const member = locals.member;
    if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
    const name = (await request.formData()).get("name");
    if (typeof name !== "string" || !NAME.test(name)) return fail(400, { error: messageOf("http.bad_request") });
    const done = await services().accounts.removePlugin(member.token, name, locals.deadline);
    if (!done.ok) {
      if (done.sessionEnded) {
        dropCookie(cookies, "session");
        redirect(303, withErrorParam("/login", done.code));
      }
      return fail(ERROR_CODES[done.code].status, { error: messageOf(done.code) });
    }
    return { done: "Removed." };
  },
};
