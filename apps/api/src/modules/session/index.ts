// The session routes: sign in with AT Protocol, sign out, who the caller is, and the member's signed-in browsers.
// Each wraps a Better Auth server call (src/libs/auth); Better Auth's own routes are not mounted.
import { Elysia, t } from "elysia";
import { authz } from "../../shared/http/route-guards.ts";
import type { Authorizer } from "../../shared/authz/index.ts";
import { ALWAYS, problem, UNTRUSTED_ORIGIN } from "../../shared/http/problem.ts";
import { NoBody } from "../../shared/http/schema.ts";
import {
  answers,
  CallbackBody,
  ClientMetadata,
  COMPLETE_STATUS,
  CompleteRefused,
  CurrentSession,
  DevicesRefused,
  EmailInfo,
  EmailRefused,
  EmailUnavailable,
  LegalAccepted,
  SignInServer,
  NoServiceIdentity,
  NoSession,
  OthersRefused,
  SessionId,
  SessionInfo,
  SessionList,
  SessionNotFound,
  ServiceDidDocument,
  SessionToken,
  SignInBody,
  EndSignInsBody,
  SignUpBody,
  SignInStarted,
  SignOutFailed,
  START_STATUS,
  StartRefused,
} from "./model.ts";
import { unreachable } from "../../utils/unreachable.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { PasskeysPort } from "../security/passkey/contracts.ts";
import type {
  OAuthClientMetadata,
  ServiceDidDocument as DidDocument,
  SessionSummary,
  SessionsPort,
} from "./contracts.ts";

export type SessionDeps = {
  readonly sessions: SessionsPort;
  readonly passkeys: Pick<PasskeysPort, "gate">;
  readonly authorizer: Authorizer;
  readonly oauthClientMetadata: () => OAuthClientMetadata;
  /** unset's did:web document, or undefined where it has no service identity. */
  readonly serviceDidDocument: () => DidDocument | undefined;
  /** The OAuth issuer that signed the member in (their sign-in server), from their saved token set; null if none. */
  readonly signInServer: (did: Did) => Promise<string | null>;
};

/** The session token a browser that may have none sends along. */
const bearerOf = (request: Request): string | undefined =>
  /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];

const body = (s: SessionSummary) => ({
  ...s,
  createdAt: s.createdAt.toISOString(),
  lastActiveAt: s.lastActiveAt.toISOString(),
});

export function plugin({
  sessions,
  passkeys,
  authorizer,
  oauthClientMetadata,
  serviceDidDocument,
  signInServer,
}: SessionDeps) {
  /** The caller's session, once the authorizer lets them manage their account's security; else why not. */

  return new Elysia({ name: "session" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/auth/oauth-client-metadata",
      {
        public: true,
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
    .get(
      "/auth/service-did-document",
      {
        public: true,
        response: { 200: ServiceDidDocument, 403: UNTRUSTED_ORIGIN, 404: NoServiceIdentity, ...ALWAYS },
        detail: {
          summary: "unset's own did:web document",
          description:
            "Web publishes this document at /.well-known/did.json. Its #atproto key signs service auth in unset's " +
            "name, such as the admissions a group host takes to let a member found a community.",
          tags: ["auth"],
        },
      },
      ({ status }) => serviceDidDocument() ?? status(404, problem(404, "not_found")),
    )
    .post(
      "/auth/sign-in/atproto",
      {
        public: true,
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
            "against this contract and this error shape, not Better Auth's routes, which are not mounted. `nonce` is " +
            "the browser's own, the same at each start: a new start ends the sign-in it had open. A browser that has a " +
            "session sends it as `Authorization: Bearer`, and it stays until the new one is in.",
          tags: ["auth"],
        },
      },
      async ({ request, body, status }) => {
        const result = await sessions.start(body.handle, body.nonce, bearerOf(request));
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
      "/auth/sign-up/atproto",
      {
        public: true,
        parse: "json",
        body: SignUpBody,
        response: {
          200: SignInStarted,
          403: UNTRUSTED_ORIGIN,
          502: StartRefused[502],
          503: StartRefused[503],
          ...ALWAYS,
          400: StartRefused[400],
        },
        detail: {
          summary: "Start creating an account: the sign-up server's URL (prompt=create)",
          description:
            "The new account signs in through the same callback as `POST /auth/sign-in/atproto`. `sign_up_closed` " +
            "when this deployment names no sign-up server.",
          tags: ["auth"],
        },
      },
      async ({ body, status }) => {
        const result = await sessions.create(body.nonce);
        if (result.ok) return { url: result.url };
        const { reason } = result;
        if (answers(START_STATUS, reason, 400)) return status(400, problem(400, reason));
        if (answers(START_STATUS, reason, 502)) return status(502, problem(502, reason));
        if (answers(START_STATUS, reason, 503)) return status(503, problem(503, reason));
        return unreachable(reason);
      },
    )
    .post(
      "/me/reconnect",
      {
        // The caller's own grant, at their own server: no resource to authorize.
        caller: { whileInactive: "signing in" },
        parse: "json",
        body: SignUpBody,
        response: {
          200: SignInStarted,
          401: NoSession,
          403: UNTRUSTED_ORIGIN,
          502: StartRefused[502],
          503: StartRefused[503],
          ...ALWAYS,
          400: StartRefused[400],
        },
        detail: {
          summary: "Start reconnecting the caller's AT Protocol account: its authorization server's URL",
          description:
            "For a member whose grant ended (`session_ended`) while this browser stayed signed in. It finishes at " +
            "`POST /auth/sign-in/atproto/callback`, which answers this same session: its age, and what the member " +
            "confirmed in it, stay as they are. Only this browser, still signed in with this session, can finish it.",
          tags: ["auth"],
        },
      },
      async ({ request, body, status }) => {
        const result = await sessions.reconnect(request.headers, body.nonce);
        if (result === "no_session") return status(401, problem(401, result));
        if (result.ok) return { url: result.url };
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
        public: true,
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
            "sends the member's browser's `User-Agent` as this request's own; the session keeps only its browser and " +
            "system name, and `address`, the IP address web saw the sign-in come from, for about a month. A browser " +
            "that already has a session sends it as `Authorization: Bearer`: `other_account` while that is a live session " +
            "of another account, which then stays, and nothing is made for the new one. `replaced` when this browser " +
            "has started another sign-in since: only the last one it started can finish.",
          tags: ["auth"],
        },
      },
      async ({ request, body, status }) => {
        const result = await sessions.complete(
          body.query,
          body.nonce,
          request.headers.get("user-agent") ?? undefined,
          body.address,
          bearerOf(request),
        );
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
      "/auth/sign-in/atproto/end",
      {
        // A browser whose session is over has sign-ins to end too: its nonce says which, as at a start.
        public: true,
        parse: "json",
        body: EndSignInsBody,
        response: { 204: t.Undefined(), 403: UNTRUSTED_ORIGIN, ...ALWAYS },
        detail: {
          summary: "End the sign-ins a browser has open, as it signs out",
          description:
            "Their callbacks are then refused as `replaced`. Web asks for it before `POST /auth/sign-out`, so no " +
            "sign-in under way in another tab signs the browser in again. The browser's session, if it has one, comes " +
            "as `Authorization: Bearer` and stays; one that a sign-in made and the browser does not send ends.",
          tags: ["auth"],
        },
      },
      async ({ request, body, status }) => {
        await sessions.endSignIns(body.nonce, bearerOf(request));
        return status(204, undefined);
      },
    )
    .post(
      "/auth/sign-out",
      {
        caller: { whileInactive: "signing in" },
        body: NoBody,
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
        caller: { whileInactive: "signing in" },
        response: { 200: SessionInfo, 401: NoSession, 403: UNTRUSTED_ORIGIN, ...ALWAYS },
        detail: {
          summary: "The caller's session: whose it is, when it ends, and whether their email is confirmed",
          description:
            "Wraps Better Auth's `auth.api.getSession` (no cookie cache) as a cheap signed-in check that answers " +
            "the DID and the session's current end, which moves forward while it is used. With the header " +
            "`session-use: none` the question counts as no use. A new session is taken only from the browser it was " +
            "made for, which the header `browser-nonce` names; the 401 to another says `sign-in: unfinished`. " +
            "`email` is their PDS's answer on whether the email is confirmed, cached for 15 minutes and asked again when older (shared/identity/email.ts). Web never sees Better Auth's session or user objects.",
          tags: ["auth"],
        },
      },
      async ({ session, request, status }) => {
        const [checked, legal] = await Promise.all([
          sessions.email(request.headers, false),
          sessions.legal(request.headers),
        ]);
        // The session ended between the two reads.
        if (checked === null || legal === undefined) return status(401, problem(401, "no_session"));
        return { did: session.did, expiresAt: session.expiresAt.toISOString(), email: checked.status, legal };
      },
    )
    .get(
      "/me/sign-in-server",
      {
        // The caller's own server, nothing more than their DID document already says publicly.
        caller: { whileInactive: "signing in" },
        response: { 200: SignInServer, 401: NoSession, 403: UNTRUSTED_ORIGIN, ...ALWAYS },
        detail: {
          summary: "The caller's sign-in server",
          description:
            "The issuer of the caller's AT Protocol grant: the server that holds their account and confirms their " +
            "email, where web sends a member whose email is not confirmed. Read from the saved token set, without " +
            "calling the server. `server` is null when no grant is kept or its issuer is not an https origin.",
          tags: ["auth"],
        },
      },
      async ({ session }) => {
        const issuer = await signInServer(session.did);
        const server = issuer !== null && URL.canParse(issuer) ? new URL(issuer) : null;
        return { server: server?.protocol === "https:" ? server.origin : null };
      },
    )
    .put(
      "/me/legal",
      {
        // The caller's own agreement, kept on their account: no resource to authorize, and no dependency on the
        // authorizer, so an authorizer outage cannot hold a member on the terms page.
        caller: { whileInactive: "signing in" },
        parse: "json",
        body: LegalAccepted,
        response: { 204: t.Void(), 401: NoSession, 403: UNTRUSTED_ORIGIN, ...ALWAYS },
        detail: {
          summary: "Record that the caller agreed to these versions of the terms and the privacy notice",
          description:
            "Web names the versions it showed (the dates at the top of its legal files); they are kept on Better " +
            "Auth's user with the time (`legalTerms`, `legalPrivacy`, `legalAcceptedAt`) and go with it when the " +
            "account is deleted. Opening a document records nothing.",
          tags: ["auth"],
        },
      },
      async ({ request, body, status }) => {
        if (!(await sessions.acceptLegal(request.headers, body))) return status(401, problem(401, "no_session"));
        return status(204, undefined);
      },
    )
    .post(
      "/me/email/check",
      {
        // The caller's own answer, nothing more than GET /me/session already tells them: no resource to authorize, and
        // no dependency on the authorizer, so an authorizer outage cannot hold a member on the verify page.
        caller: { whileInactive: "signing in" },
        body: NoBody,
        response: { 200: EmailInfo, 401: EmailRefused, 403: UNTRUSTED_ORIGIN, 503: EmailUnavailable, ...ALWAYS },
        detail: {
          summary: "Ask the caller's PDS again whether their email is confirmed",
          description:
            "Reads `emailConfirmed` from the member's PDS (com.atproto.server.getSession) now, whatever the cached " +
            "answer's age, and stores the answer on Better Auth's user (`emailVerified`, `emailCheckedAt`); the " +
            "address itself is never read or kept. `unknown`: the grant does not allow `account:email`. " +
            "`pds_unreachable`: the PDS did not answer in time, and the cached answer stays. `session_ended`: unset " +
            "has no working grant from the member, who reconnects; this browser stays signed in.",
          tags: ["auth"],
        },
      },
      async ({ request, status }) => {
        const checked = await sessions.email(request.headers, true);
        if (checked === null) return status(401, problem(401, "no_session"));
        if (checked.asked === "ended") return status(401, problem(401, "session_ended"));
        if (checked.asked === "unavailable") return status(503, problem(503, "pds_unreachable"));
        return { email: checked.status };
      },
    )
    .get(
      "/me/sessions",
      {
        authz: { resource: "account", action: "manage_security", whileInactive: "own account" },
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
        const result = await sessions.list(request.headers);
        if (result.ok) return { data: result.sessions.map(body) };
        if (result.reason === "sign_in_again") return status(403, problem(403, result.reason));
        return status(401, problem(401, result.reason));
      },
    )
    .delete(
      "/me/sessions",
      {
        authz: { resource: "account", action: "manage_security", whileInactive: "own account" },
        response: {
          204: t.Undefined(),
          401: OthersRefused[401],
          403: OthersRefused[403],
          503: OthersRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Sign out every other browser, and every agent for now",
          description:
            "Wraps Better Auth's `auth.api.revokeOtherSessions`: every live session of the member but this one ends, " +
            "so the AT Protocol grant stays. Their chat devices end with them. For now it also disconnects every " +
            "agent the member allowed: their consents and tokens are deleted (decision 4; P25 may split the two). " +
            "A member with a way to confirm must have used one in the last five minutes, else `passkey_required`; " +
            "a member with none must have signed in within ten minutes, else `sign_in_again`.",
          tags: ["auth"],
        },
      },
      async ({ request, status }) => {
        const gate = await passkeys.gate(request.headers);
        if (gate === "no_session") return status(401, problem(401, gate));
        if (gate !== null) return status(403, problem(403, gate));
        const outcome = await sessions.endOthers(request.headers);
        if (outcome === "no_session") return status(401, problem(401, outcome));
        return status(204, undefined);
      },
    )
    .delete(
      "/me/sessions/:id",
      {
        authz: { resource: "account", action: "manage_security", whileInactive: "own account" },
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
