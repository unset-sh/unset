// GET /settings/account/export: everything unset.sh keeps about the member, as a JSON file to keep. A refusal goes
// back to Settings › Account, which says what to do; a session that ended goes to sign in.
import { redirect } from "@sveltejs/kit";
import { AppError } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { plainRefusal as refused, refusalCode } from "#lib/server/route.ts";
import type { RequestHandler } from "./$types";

/** Where a refusal lands, its code in `export_error`. */
const back = (code: string) => `/settings/account?export_error=${encodeURIComponent(code)}#your-data`;

export const GET: RequestHandler = async ({ locals, cookies }) => {
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const read = await services()
    .accounts.exportData(member.token, locals.deadline)
    .catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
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
