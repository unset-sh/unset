// GET /plugins/<name>/frame/<ui>: the plugin's UI page from its own package, for the member who has it enabled, named
// by its SHA-256. A page never changes under its hash, so the member's browser keeps it (private, immutable); a hash
// that is not the installed page's is not found. The hook serves it under PLUGIN_FRAME_CSP (lib/server/http/csp.ts):
// no origin, no network, framed only by this origin.
import { error } from "@sveltejs/kit";
import { ERROR_CODES } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { PLUGIN_FRAME_CACHE } from "#lib/server/http/csp.ts";
import { memberOf } from "#lib/server/route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, locals }) => {
  const ui = await services().accounts.pluginUi(memberOf(locals).token, params.name, locals.deadline);
  if (!ui.ok) error(ERROR_CODES[ui.code].status, ui.code);
  if (ui.hash !== params.ui) error(404, "plugins.not_found");
  return new Response(ui.html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": PLUGIN_FRAME_CACHE },
  });
};
