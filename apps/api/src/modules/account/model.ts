// The account route's refusals.
import { Problem } from "../../server/problem.ts";

/**
 * No session (401); the origin gate, a denial, a session older than a day, or no passkey confirmed in the last five
 * minutes (403); no decision, records on the member's PDS that could not all be deleted, or an erasure that did
 * not finish (503), each of which may be tried again.
 */
export const DeleteRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "sign_in_again", "passkey_required"]),
  503: Problem(503, ["authorization_unavailable", "failed", "records_failed"]),
} as const;
