// The account route's refusals.
import { Problem } from "../../server/problem.ts";

/**
 * No session (401); the origin gate, a denial, or a session older than a day (403); no decision, or an erasure that did
 * not finish (503), either of which may be tried again.
 */
export const DeleteRefused = {
  401: Problem(401, ["no_session"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "sign_in_again"]),
  503: Problem(503, ["authorization_unavailable", "failed"]),
} as const;
