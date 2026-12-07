// GET /plugins/<name>: the plugin's page, for the member who has it enabled. Its `invoke` action runs the plugin's
// backend with the input its frame sent, and answers the outcome for the page to pass back to the frame.
import { error, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ params, locals, cookies }) => {
  const member = locals.member;
  if (member === undefined) throw new Error("plugin: reached without a session");
  const read = await services().accounts.plugins(member.token, locals.deadline);
  if (!read.ok) {
    if (read.sessionEnded) {
      dropCookie(cookies, "session");
      redirect(303, withErrorParam("/login", read.code));
    }
    error(ERROR_CODES[read.code].status, read.code);
  }
  const plugin = read.plugins.find((p) => p.name === params.name && p.installation?.enabled === true);
  if (plugin === undefined) error(404, "plugins.not_found");
  return { name: plugin.name, title: plugin.title };
};

export const actions: Actions = {
  invoke: async ({ params, request, locals }) => {
    const member = locals.member;
    if (member === undefined) return fail(401, { error: messageOf("login.session_ended") });
    let input: unknown;
    try {
      input = JSON.parse(String((await request.formData()).get("input") ?? "null"));
    } catch {
      return fail(400, { error: messageOf("http.bad_request") });
    }
    const ran = await services().accounts.invokePlugin(member.token, params.name, input, locals.deadline);
    if (!ran.ok) return fail(ERROR_CODES[ran.code].status, { error: messageOf(ran.code) });
    return { outcome: ran.outcome };
  },
};
