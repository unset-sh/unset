// GET /plugins/<name>: the plugin's page, for the member who has it enabled. Its `invoke` action runs the plugin's
// backend with the input its frame sent, and answers the outcome for the page to pass back to the frame. `?at=` is a
// place in the plugin's page, as its notices name one; the frame opens with it as its location hash.
import { error, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { notAllowed } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { memberOf, refusalCode } from "#lib/server/route.ts";
import type { Actions, PageServerLoad } from "./$types";

const PLACE = /^[A-Za-z0-9._~/?=&%-]{1,200}$/;

export const load: PageServerLoad = async ({ params, url, locals, cookies }) => {
  const read = await services().accounts.plugins(memberOf(locals).token, locals.deadline);
  if (!read.ok) {
    const code = refusalCode(read, cookies);
    error(ERROR_CODES[code].status, code);
  }
  const plugin = read.plugins.find((p) => p.name === params.name && p.installation?.enabled === true);
  if (plugin === undefined) error(404, "plugins.not_found");
  const at = url.searchParams.get("at");
  return {
    name: plugin.name,
    title: plugin.title,
    ui: plugin.ui,
    at: at !== null && PLACE.test(at) ? at : null,
    notAllowed: notAllowed(plugin),
  };
};

export const actions: Actions = {
  invoke: async ({ params, request, locals, cookies }) => {
    const member = memberOf(locals);
    let input: unknown;
    try {
      input = JSON.parse(String((await request.formData()).get("input") ?? "null"));
    } catch {
      return fail(400, { error: messageOf("http.bad_request") });
    }
    const ran = await services().accounts.invokePlugin(member.token, params.name, input, locals.deadline);
    if (!ran.ok) {
      const code = refusalCode(ran, cookies);
      return fail(ERROR_CODES[code].status, { error: messageOf(code) });
    }
    return { outcome: ran.outcome };
  },
};
