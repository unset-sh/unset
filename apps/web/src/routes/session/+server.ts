// GET /session: whether this browser is still signed in, asked by an open window about itself (#lib/shell/every-tab.ts).
// 204 for the member it was opened for, 401 for nobody; the request gate answers 409 when it is somebody else.
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ locals }) =>
  new Response(null, { status: locals.member === undefined ? 401 : 204, headers: { "cache-control": "no-store" } });
