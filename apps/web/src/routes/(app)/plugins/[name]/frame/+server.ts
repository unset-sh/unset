// GET /plugins/<name>/frame: the plugin's UI page from its own image, for the member who has it enabled. The hook
// serves it under PLUGIN_FRAME_CSP (lib/server/http/csp.ts): no origin, no network, framed only by this origin.
import { error } from "@sveltejs/kit";
import { ERROR_CODES } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, locals }) => {
  const member = locals.member;
  if (member === undefined) throw new Error("plugin frame: reached without a session");
  const ui = await services().accounts.pluginUi(member.token, params.name, locals.deadline);
  if (!ui.ok) error(ERROR_CODES[ui.code].status, ui.code);
  return new Response(ui.html, { headers: { "content-type": "text/html; charset=utf-8" } });
};
