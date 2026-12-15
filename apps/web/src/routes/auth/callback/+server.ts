// GET /auth/callback: where the account's server sends the browser back. lib/server/sign-in does the work.
import { completeSignIn } from "#lib/server/sign-in/sign-in.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ request, cookies, locals, getClientAddress }) =>
  completeSignIn(request, cookies, peerOf(getClientAddress), locals.deadline);

function peerOf(getClientAddress: () => string): string | undefined {
  try {
    return getClientAddress();
  } catch {
    return undefined;
  }
}
