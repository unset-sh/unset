// The session routes: sign in with AT Protocol, sign out, and who the caller is. Each wraps one Better Auth server
// call (src/adapters/auth), so web codes against this contract and this error shape, never Better Auth's own routes,
// which are not mounted (docs/api-conventions.md).
import { Elysia, t } from "elysia";
import { ALWAYS, problem, UNTRUSTED_ORIGIN, WITH_BODY } from "../../server/problem.ts";
import {
  CallbackBody,
  CompleteRefused,
  NoSession,
  SessionInfo,
  SessionToken,
  SignInBody,
  SignInStarted,
  SignOutFailed,
  StartRefused,
} from "./model.ts";
import type { CompleteFailure, SessionsPort, StartFailure } from "./service.ts";

export type SessionDeps = { readonly sessions: SessionsPort };

/** What each route needs before it runs (src/server/internal-api.ts `ROUTE_ACCESS`). */
export const SESSION_ACCESS = {
  "POST /auth/sign-in/atproto": "public",
  "POST /auth/sign-in/atproto/callback": "public",
  "POST /auth/sign-out": "caller",
  "GET /me/session": "caller",
} as const;

/** Status for each refusal: the member's input (400), or a server that could not be reached (503). */
const START_STATUS: Record<StartFailure, 400 | 502 | 503> = {
  handle_unverified: 400,
  handle_not_found: 400,
  identity_unavailable: 503,
  pds_unreachable: 503,
  failed: 502,
};
const COMPLETE_STATUS: Record<CompleteFailure, 400 | 502 | 503> = {
  consent_denied: 400,
  expired: 400,
  state_mismatch: 400,
  account_mismatch: 400,
  scope_missing: 400,
  pds_unreachable: 503,
  failed: 502,
};

export function sessionRoutes({ sessions }: SessionDeps) {
  return new Elysia({ name: "session" })
    .post(
      "/auth/sign-in/atproto",
      async ({ body, status }) => {
        const result = await sessions.start(body.handle, body.nonce);
        if (result.ok) return { url: result.url };
        // One branch per status, so each answer is checked against that status's schema.
        switch (START_STATUS[result.reason]) {
          case 400:
            return status(400, problem(400, result.reason));
          case 502:
            return status(502, problem(502, result.reason));
          case 503:
            return status(503, problem(503, result.reason));
        }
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
        // One branch per status, so each answer is checked against that status's schema.
        switch (COMPLETE_STATUS[result.reason]) {
          case 400:
            return status(400, problem(400, result.reason));
          case 502:
            return status(502, problem(502, result.reason));
          case 503:
            return status(503, problem(503, result.reason));
        }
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
        return session === null ? status(401, problem(401, "no_session")) : { did: session.did };
      },
      {
        response: { 200: SessionInfo, 401: NoSession, 403: UNTRUSTED_ORIGIN, ...ALWAYS },
        detail: {
          summary: "The caller's session: whose it is",
          description:
            "Wraps Better Auth's `auth.api.getSession` (no cookie cache) as a cheap signed-in check that answers " +
            "the DID alone, so web never sees Better Auth's session or user objects.",
          tags: ["auth"],
        },
      },
    );
}
