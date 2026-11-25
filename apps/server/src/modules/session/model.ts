// The session routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";
import { COMPLETE_FAILURES, START_FAILURES } from "./service.ts";

/**
 * What binds a sign-in to the browser that started it: 32 random bytes, base64url, that web keeps in that browser's
 * cookie and sends with the start and again with the callback. A callback with another nonce is refused.
 */
const Nonce = t.String({ pattern: "^[A-Za-z0-9_-]{43}$" });
/** The longest handle (https://atproto.com/specs/handle). */
export const SignInBody = closed({ handle: t.String({ minLength: 1, maxLength: 253 }), nonce: Nonce });
export const SignInStarted = closed({ url: t.String({ format: "uri" }) });
/** The callback URL's query exactly as the authorization server sent it, without the `?`. */
export const CallbackBody = closed({ query: t.String({ minLength: 1, maxLength: 4096 }), nonce: Nonce });
export const SessionToken = closed({ sessionToken: t.String({ minLength: 1 }) });
export const SessionInfo = closed({ did: t.String({ minLength: 1 }) });

export const StartRefused = {
  400: Problem(400, [...START_FAILURES, "invalid_request"]),
  502: Problem(502, START_FAILURES),
  503: Problem(503, START_FAILURES),
} as const;
export const CompleteRefused = {
  400: Problem(400, [...COMPLETE_FAILURES, "invalid_request"]),
  502: Problem(502, COMPLETE_FAILURES),
  503: Problem(503, COMPLETE_FAILURES),
} as const;
export const NoSession = Problem(401, ["no_session"]);
export const SignOutFailed = Problem(503, ["failed"]);
