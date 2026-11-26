// The session routes: sign in with AT Protocol, sign out, and who the caller is. Each wraps one Better Auth server
// call (src/adapters/auth), so web codes against this contract and this error shape, never Better Auth's own routes,
// which are not mounted (docs/api-conventions.md).
import { Elysia, t } from "elysia";
import { ALWAYS, problem, UNTRUSTED_ORIGIN, WITH_BODY } from "../../server/problem.ts";
import {
  answers,
  CallbackBody,
  COMPLETE_STATUS,
  CompleteRefused,
  NoSession,
  SessionInfo,
  SessionToken,
  SignInBody,
  SignInStarted,
  SignOutFailed,
  START_STATUS,
  StartRefused,
} from "./model.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { SessionsPort } from "./service.ts";

export type SessionDeps = { readonly sessions: SessionsPort };

/** What each route needs before it runs (src/server/internal-api.ts `ROUTE_ACCESS`). */
export const SESSION_ACCESS = {
  "POST /auth/sign-in/atproto": "public",
  "POST /auth/sign-in/atproto/callback": "public",
  "POST /auth/sign-out": "caller",
  "GET /me/session": "caller",
} as const;

export function sessionRoutes({ sessions }: SessionDeps) {
  return new Elysia({ name: "session" })
    .post(
      "/auth/sign-in/atproto",
      async ({ body, status }) => {
        const result = await sessions.start(body.handle, body.nonce);
        if (result.ok) return { url: result.url };
        // One branch per status, so each answer is checked against that status's schema; a reason with no status
        // left is `never`, so a new one fails the type check until it has a status.
        const { reason } = result;
        if (answers(START_STATUS, reason, 400)) return status(400, problem(400, reason));
        if (answers(START_STATUS, reason, 502)) return status(502, problem(502, reason));
        if (answers(START_STATUS, reason, 503)) return status(503, problem(503, reason));
        return unreachable(reason);
      },
      {
        parse: "json",
        body: SignInBody,
        response: {
          200: SignInStarted,
          400: StartRefused[400],
          403: UNTRUSTED_ORIGIN,
          502: StartRefused[502],
          503: StartRefused[503],
          ...WITH_BODY,
        },
        detail: {
          summary: "Start a sign-in: the authorization server's URL for a handle",
          description:
            "Wraps Better Auth's `auth.api.atprotoSignIn` (backend's server-only atproto plugin), so web codes " +
            "against this contract and this error shape, not Better Auth's routes, which are not mounted.",
          tags: ["auth"],
        },
      },
    )
    .post(
      "/auth/sign-in/atproto/callback",
      async ({ body, status }) => {
        const result = await sessions.complete(body.query, body.nonce);
        if (result.ok) return { sessionToken: result.sessionToken };
        // One branch per status, so each answer is checked against that status's schema; a reason with no status
        // left is `never`, so a new one fails the type check until it has a status.
        const { reason } = result;
        if (answers(COMPLETE_STATUS, reason, 400)) return status(400, problem(400, reason));
        if (answers(COMPLETE_STATUS, reason, 502)) return status(502, problem(502, reason));
        if (answers(COMPLETE_STATUS, reason, 503)) return status(503, problem(503, reason));
        return unreachable(reason);
      },
      {
        parse: "json",
        body: CallbackBody,
        response: {
          200: SessionToken,
          400: CompleteRefused[400],
          403: UNTRUSTED_ORIGIN,
          502: CompleteRefused[502],
          503: CompleteRefused[503],
          ...WITH_BODY,
        },
        detail: {
          summary: "Complete a sign-in from the callback query: a session token",
          description:
            "Wraps Better Auth's `auth.api.atprotoCallback`: it finds or creates the member for the DID the " +
            "authorization server vouched for and starts a Better Auth session tied to that DID's token set.",
          tags: ["auth"],
        },
      },
    )
    .post(
      "/auth/sign-out",
      async ({ request, status }) => {
        const outcome = await sessions.signOut(request.headers);
        if (outcome === "no_session") return status(401, problem(401, "no_session"));
        if (outcome === "failed") return status(503, problem(503, "failed"));
        return status(204, undefined);
      },
      {
        response: {
          204: t.Undefined(),
          401: NoSession,
          403: UNTRUSTED_ORIGIN,
          503: SignOutFailed,
          ...ALWAYS,
        },
        detail: {
          summary: "End the caller's session: this browser only",
          description:
            "Wraps Better Auth's `auth.api.atprotoSignOut`, which deletes this session only; the member's other " +
            "browsers stay signed in. When it was the account's last session, the AT Protocol grant is revoked too, " +
            "so no grant outlives its sessions.",
          tags: ["auth"],
        },
      },
    )
    .get(
      "/me/session",
      async ({ request, status }) => {
        const session = await sessions.current(request.headers);
        return session === null
          ? status(401, problem(401, "no_session"))
          : { did: session.did, expiresAt: session.expiresAt.toISOString() };
      },
      {
        response: { 200: SessionInfo, 401: NoSession, 403: UNTRUSTED_ORIGIN, ...ALWAYS },
        detail: {
          summary: "The caller's session: whose it is and when it ends",
          description:
            "Wraps Better Auth's `auth.api.getSession` (no cookie cache) as a cheap signed-in check that answers " +
            "the DID and the session's current end, which moves forward while it is used, so web's cookie can end " +
            "with it. Web never sees Better Auth's session or user objects.",
          tags: ["auth"],
        },
      },
    );
}
