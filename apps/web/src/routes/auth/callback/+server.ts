// GET /auth/callback: where the account's server sends the browser back. lib/server/sign-in does the work.
import { completeSignIn } from "#lib/server/sign-in/sign-in.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ request, cookies, locals }) =>
  completeSignIn(request, cookies, locals.clientIp?.signInAddress() ?? null, locals.deadline);
