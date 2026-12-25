// POST /settings/account/export: everything unset.sh keeps about the member, as a JSON file to keep. It uses up the
// member's confirmation, so only their own window's form starts it (the request gate) and it is never tried again by
// itself. A refusal goes back to Settings › Account, which says what to do; a session that ended goes to sign in.
import { redirect } from "@sveltejs/kit";
import { services } from "#lib/server/compose.ts";
import { asRefusal, memberOf, refusalCode } from "#lib/server/route.ts";
import type { RequestHandler } from "./$types";

/** Where a refusal lands, its code in `export_error`. */
const back = (code: string) => `/settings/account?export_error=${encodeURIComponent(code)}#your-data`;

/** No answer, or one nobody planned: whatever the cause, there is no file. */
const unanswered = (cause: unknown) => ({ ...asRefusal(cause), code: "export.unavailable" as const });

export const POST: RequestHandler = async ({ locals, cookies }) => {
  const read = await services().accounts.exportData(memberOf(locals).token, locals.deadline).catch(unanswered);
  if (!read.ok) redirect(303, back(refusalCode(read, cookies)));
  const day = new Date().toISOString().slice(0, 10);
  return new Response(JSON.stringify(read.data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      "content-disposition": `attachment; filename="unset-data-${day}.json"`,
    },
  });
};
