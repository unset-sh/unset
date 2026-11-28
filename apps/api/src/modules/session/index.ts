// The session routes: sign in with AT Protocol, sign out, who the caller is, and the member's signed-in browsers
// (their Devices settings, Alex 2026-11-26). Each wraps Better Auth server
// call (src/adapters/auth), so web codes against this contract and this error shape, never Better Auth's own routes,
// which are not mounted (docs/api-conventions.md).
import { Elysia, t } from "elysia";
import { type Authorizer, ownAccount, principalOf } from "../../domains/access/index.ts";
import { ALWAYS, problem, UNTRUSTED_ORIGIN } from "../../server/problem.ts";
import {
  answers,
  CallbackBody,
  ClientMetadata,
  COMPLETE_STATUS,
  CompleteRefused,
  CurrentSession,
  DevicesRefused,
  NoSession,
  SessionId,
  SessionInfo,
  SessionList,
  SessionNotFound,
  SessionToken,
  SignInBody,
  SignInStarted,
  SignOutFailed,
  START_STATUS,
  StartRefused,
} from "./model.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { OAuthClientMetadata, SessionSummary, SessionsPort } from "./service.ts";

export type SessionDeps = {
  readonly sessions: SessionsPort;
  readonly authorizer: Authorizer;
  readonly oauthClientMetadata: () => OAuthClientMetadata;
};

/** What each route needs before it runs (src/server/internal-api.ts `ROUTE_ACCESS`). */
export const SESSION_ACCESS = {
  "GET /auth/oauth-client-metadata": "public",
  "POST /auth/sign-in/atproto": "public",
  "POST /auth/sign-in/atproto/callback": "public",
  "POST /auth/sign-out": "caller",
  "GET /me/session": "caller",
  "GET /me/sessions": { resource: "account", action: "manage_security" },
  "DELETE /me/sessions/:id": { resource: "account", action: "manage_security" },
} as const;

const body = (s: SessionSummary) => ({
  ...s,
  createdAt: s.createdAt.toISOString(),
  lastActiveAt: s.lastActiveAt.toISOString(),
});

export function sessionRoutes({ sessions, authorizer, oauthClientMetadata }: SessionDeps) {
  /** The caller's session, once the authorizer lets them manage their account's security; else why not. */
  async function allowed(headers: Headers) {
    const session = await sessions.current(headers);
    if (session === null) return "no_session";
    const decision = await authorizer.may(principalOf(session), "manage_security", ownAccount(session.did));
    if (decision === "unavailable") return "authorization_unavailable";
    if (decision === "deny") return "forbidden";
    return session;
  }

  return new Elysia({ name: "session" })
    .get(
      "/auth/oauth-client-metadata",
      {
        response: { 200: ClientMetadata, 403: UNTRUSTED_ORIGIN, ...ALWAYS },
        detail: {
          summary: "The OAuth client's public registration document",
          description:
            "Web publishes this document at /oauth-client-metadata.json. It contains public signing keys only.",
          tags: ["auth"],
        },
      },
      () => oauthClientMetadata(),
    )
    .post(
      "/auth/sign-in/atproto",
      {
        parse: "json",
        body: SignInBody,
        response: {
          200: SignInStarted,
          403: UNTRUSTED_ORIGIN,
          502: StartRefused[502],
          503: StartRefused[503],
          ...ALWAYS,
          // After ALWAYS, so this route's codes stay with the shared `invalid_request`.
          400: StartRefused[400],
        },
        detail: {
          summary: "Start a sign-in: the authorization server's URL for a handle",
          description:
            "Wraps Better Auth's `auth.api.atprotoSignIn` (backend's server-only atproto plugin), so web codes " +
            "against this contract and this error shape, not Better Auth's routes, which are not mounted.",
          tags: ["auth"],
        },
      },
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
    )
    .post(
      "/auth/sign-in/atproto/callback",
      {
        parse: "json",
        body: CallbackBody,
        response: {
          200: SessionToken,
          403: UNTRUSTED_ORIGIN,
          502: CompleteRefused[502],
          503: CompleteRefused[503],
          ...ALWAYS,
          // After ALWAYS, so this route's codes stay with the shared `invalid_request`.
          400: CompleteRefused[400],
        },
        detail: {
          summary: "Complete a sign-in from the callback query: a session token and its expiry",
          description:
            "Wraps Better Auth's `auth.api.atprotoCallback`: it finds or creates the member for the DID the " +
            "authorization server vouched for and starts a Better Auth session tied to that DID's token set. Web " +
            "sends the member's browser's `User-Agent` as this request's own, kept with the session for Devices.",
          tags: ["auth"],
        },
      },
      async ({ request, body, status }) => {
        const result = await sessions.complete(body.query, body.nonce, request.headers.get("user-agent") ?? undefined);
        if (result.ok) return { sessionToken: result.sessionToken, expiresAt: result.expiresAt.toISOString() };
        // One branch per status, so each answer is checked against that status's schema; a reason with no status
        // left is `never`, so a new one fails the type check until it has a status.
        const { reason } = result;
        if (answers(COMPLETE_STATUS, reason, 400)) return status(400, problem(400, reason));
        if (answers(COMPLETE_STATUS, reason, 502)) return status(502, problem(502, reason));
        if (answers(COMPLETE_STATUS, reason, 503)) return status(503, problem(503, reason));
        return unreachable(reason);
      },
    )
    .post(
      "/auth/sign-out",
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
      async ({ request, status }) => {
        const outcome = await sessions.signOut(request.headers);
        if (outcome === "no_session") return status(401, problem(401, "no_session"));
        if (outcome === "failed") return status(503, problem(503, "failed"));
        return status(204, undefined);
      },
    )
    .get(
      "/me/session",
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
      async ({ request, status }) => {
        const session = await sessions.current(request.headers);
        return session === null
          ? status(401, problem(401, "no_session"))
          : { did: session.did, expiresAt: session.expiresAt.toISOString() };
      },
    )
    .get(
      "/me/sessions",
      {
        response: {
          200: SessionList,
          401: DevicesRefused[401],
          403: DevicesRefused[403],
          503: DevicesRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The caller's signed-in browsers",
          description:
            "Wraps Better Auth's `auth.api.listSessions`: the member's live sessions, newest first, without their " +
            "tokens. `sign_in_again`: the session started more than a day ago (Better Auth's `freshAge`, which its " +
            "session list requires), so the member signs in again first.",
          tags: ["auth"],
        },
      },
      async ({ request, status }) => {
        const caller = await allowed(request.headers);
        if (caller === "no_session") return status(401, problem(401, caller));
        if (caller === "forbidden") return status(403, problem(403, caller));
        if (caller === "authorization_unavailable") return status(503, problem(503, caller));
        const result = await sessions.list(request.headers);
        if (result.ok) return { data: result.sessions.map(body) };
        if (result.reason === "sign_in_again") return status(403, problem(403, result.reason));
        return status(401, problem(401, result.reason));
      },
    )
    .delete(
      "/me/sessions/:id",
      {
        params: SessionId,
        response: {
          204: t.Undefined(),
          401: DevicesRefused[401],
          403: DevicesRefused[403],
          404: SessionNotFound,
          409: CurrentSession,
          503: DevicesRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Sign out another of the caller's browsers",
          description:
            "Wraps Better Auth's `auth.api.revokeSession` for a session found in the caller's own list. " +
            "`current_session`: this browser's own, which signs out with `POST /auth/sign-out` instead, so the AT " +
            "Protocol grant ends with the account's last session. Another member's session is `not_found`.",
          tags: ["auth"],
        },
      },
      async ({ request, params, status }) => {
        const caller = await allowed(request.headers);
        if (caller === "no_session") return status(401, problem(401, caller));
        if (caller === "forbidden") return status(403, problem(403, caller));
        if (caller === "authorization_unavailable") return status(503, problem(503, caller));
        const outcome = await sessions.end(request.headers, params.id);
        switch (outcome) {
          case "ok":
            return status(204, undefined);
          case "no_session":
            return status(401, problem(401, outcome));
          case "sign_in_again":
            return status(403, problem(403, outcome));
          case "current":
            return status(409, problem(409, "current_session"));
          case "not_found":
            return status(404, problem(404, outcome));
          default:
            return unreachable(outcome);
        }
      },
    );
}
