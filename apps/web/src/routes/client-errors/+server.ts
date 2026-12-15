// POST /client-errors: a browser's report of an error no page handled, logged as `client.error` by route, class and status.
import { error } from "@sveltejs/kit";
import { reportFrom } from "#lib/client-errors/report.ts";
import { services } from "#lib/server/compose.ts";
import { ROUTES } from "#lib/server/http/route-table.ts";
import type { RequestHandler } from "./$types";

const KNOWN_ROUTES: ReadonlySet<string> = new Set(Object.keys(ROUTES));
const FORM = "application/x-www-form-urlencoded";

export const POST: RequestHandler = async ({ request }) => {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== FORM) error(415, { message: "http.unsupported_media_type" });
  const report = reportFrom(await request.text(), KNOWN_ROUTES);
  if (report === undefined) error(400, { message: "http.bad_request" });
  services().log.warn("client.error", report);
  return new Response(null, { status: 204 });
};
