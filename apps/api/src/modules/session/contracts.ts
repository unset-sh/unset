// What the session routes call: the Unset session over Better Auth, implemented by src/libs/auth/index.ts
// `createSessions`. No Elysia here: the controller (./index.ts) turns each outcome into an HTTP answer.
import type { EmailCheck } from "../../shared/identity/email.ts";
import type { AccountUser, Did } from "../../shared/identity/index.ts";

/** The public OAuth registration document. Only public ES256 coordinates can cross this boundary. */
/** unset's did:web document: one `#atproto` Multikey, a handle and a PDS. */
export type ServiceDidDocument = {
  readonly "@context": string[];
  readonly id: string;
  readonly alsoKnownAs: string[];
  readonly verificationMethod: {
    readonly id: string;
    readonly type: "Multikey";
    readonly controller: string;
    readonly publicKeyMultibase: string;
  }[];
  readonly service: {
    readonly id: "#atproto_pds";
    readonly type: "AtprotoPersonalDataServer";
    readonly serviceEndpoint: string;
  }[];
};

export type OAuthClientMetadata = {
  readonly client_id: string;
  readonly application_type: "web" | "native";
  readonly client_name?: string;
  readonly client_uri?: string;
  readonly tos_uri?: string;
  readonly policy_uri?: string;
  readonly redirect_uris: string[];
  readonly scope: string;
  readonly response_types: ["code"];
  readonly grant_types: ["authorization_code", "refresh_token"];
  readonly dpop_bound_access_tokens: true;
  readonly token_endpoint_auth_method: "none" | "private_key_jwt";
  readonly token_endpoint_auth_signing_alg?: "ES256";
  readonly jwks?: {
    readonly keys: {
      readonly kty: "EC";
      readonly crv: "P-256";
      readonly alg: "ES256";
      readonly kid: string;
      readonly x: string;
      readonly y: string;
      readonly nbf?: number;
      readonly exp?: number;
      readonly revoked?: { readonly revoked_at: number };
    }[];
  };
};

export const START_FAILURES = [
  "handle_unverified",
  "handle_not_found",
  "identity_unavailable",
  "pds_unreachable",
  "failed",
  "sign_up_closed",
  "already_signed_in",
] as const;
export const COMPLETE_FAILURES = [
  "consent_denied",
  "expired",
  "state_mismatch",
  "account_mismatch",
  "deleting",
  "other_account",
  "replaced",
  "pds_unreachable",
  "failed",
  "scope_missing",
  "spaces_unsupported",
] as const;
export type StartFailure = (typeof START_FAILURES)[number];
export type CompleteFailure = (typeof COMPLETE_FAILURES)[number];

/** One of the member's signed-in browsers, as Security settings list it. Its token never leaves backend. */
export type SessionSummary = {
  readonly id: string;
  /** The browser this request came from. */
  readonly current: boolean;
  /** "Firefox on macOS": coarse, from the User-Agent it sent at sign-in (utils/device-label.ts). */
  readonly label: string;
  readonly createdAt: Date;
  /** When it was last renewed: Better Auth renews a session on its first use each day, so this is within a day. */
  readonly lastActiveAt: Date;
  /** The address it signed in from (an IPv6 address as its /64 prefix), or null once 30 days have passed. */
  readonly address: string | null;
};

/**
 * The request header by which web says that a question about the session is no use of it (`none`): an open tab asks by
 * itself, and that alone must not keep its member signed in. A header, since the guard reads the session before the
 * route does (shared/http/route-guards.ts).
 */
export const SESSION_USE = "session-use";

/**
 * The request header with the browser's sign-in nonce, or `NO_BROWSER_NONCE`, which web sends with each call that can be
 * the first with a session. Only that first use looks at it, so that a session works in the browser it was made for
 * alone (libs/auth/sign-in-attempts.ts). A first use without the header is no session.
 */
export const BROWSER_NONCE_HEADER = "browser-nonce";
/** What the header says for a browser that has no nonce. */
export const NO_BROWSER_NONCE = "none";

export type SessionsPort = {
  /**
   * `nonce`: the browser's own, the same at each of its starts. A start ends the sign-in this browser had open, whose
   * callback is then refused as `replaced`. `held`: the session token the browser has, which stays until the new one is
   * in. One that a sign-in of this browser made and that it does not send ends, unless the browser has used it: then
   * this start is late, and refused as `already_signed_in`. Signing in again from a session needs it alive at the
   * callback too.
   */
  start(
    handle: string,
    nonce: string,
    held?: string,
  ): Promise<{ ok: true; url: string } | { ok: false; reason: StartFailure }>;
  /**
   * A new AT Protocol grant for the signed-in caller, whose own ended, from their authorization server. It finishes at
   * the same callback, in this browser only, and the session stays the same one.
   */
  reconnect(
    headers: Headers,
    nonce: string,
  ): Promise<{ ok: true; url: string } | { ok: false; reason: StartFailure } | "no_session">;
  /** A new account at the sign-up server: its creation page's URL, signed in at the same callback. */
  create(nonce: string): Promise<{ ok: true; url: string } | { ok: false; reason: StartFailure }>;
  /**
   * `userAgent`: the member's browser, as web passes it on, named with the session so Security can tell it apart.
   * `address`: the IP address web saw the sign-in come from, when web knows the visitor's own.
   * `held`: the session token that browser already has. While it is a live session of another account, the sign-in is
   * refused as `other_account`: one browser is signed in to one account. A reconnect needs it, and answers it again
   * (`reconnected`); once that session is over the answer is `expired`.
   */
  complete(
    query: string,
    nonce: string | undefined,
    userAgent: string | undefined,
    address: string | undefined,
    held?: string,
  ): Promise<
    { ok: true; sessionToken: string; expiresAt: Date; reconnected: boolean } | { ok: false; reason: CompleteFailure }
  >;
  /** Ends the sign-ins this browser has open: their callbacks are refused as `replaced`. `held` as at a start. */
  endSignIns(nonce: string, held?: string): Promise<void>;
  /** With `SESSION_USE` set to `none` in `headers` the read, and every other of the request, leaves the session's end. */
  current(headers: Headers): Promise<{ readonly did: Did; readonly expiresAt: Date } | null>;
  /** The caller with their user, for a write that is only theirs to make. Null when there is no session. */
  viewer(headers: Headers): Promise<AccountUser | null>;
  /**
   * Whether the caller's email is confirmed, as their PDS says: the cached answer, or a new one when it is stale or
   * `fresh` is set (shared/identity/email.ts). Null when there is no session; `asked` is `ended`
   * when their grant is gone, and the status is then the last answer.
   */
  email(headers: Headers, fresh: boolean): Promise<EmailCheck | null>;
  /** The versions (dates) of the terms and privacy notice the caller last agreed to; null when never, undefined when
   * there is no session. */
  legal(headers: Headers): Promise<{ readonly terms: string; readonly privacy: string } | null | undefined>;
  /** Records that the caller agreed to these versions now; false when there is no session. */
  acceptLegal(headers: Headers, versions: { readonly terms: string; readonly privacy: string }): Promise<boolean>;
  signOut(headers: Headers): Promise<"ok" | "no_session" | "failed">;
  /**
   * The member's signed-in browsers, newest first. `sign_in_again`: the session started more than a day ago (Better
   * Auth's `freshAge`, which its session list requires).
   */
  list(
    headers: Headers,
  ): Promise<{ ok: true; sessions: SessionSummary[] } | { ok: false; reason: "no_session" | "sign_in_again" }>;
  /**
   * Signs out another of the member's browsers. `current`: this browser, which signs out instead, so the AT Protocol
   * grant ends with the account's last session. `not_found`: no live session of this member has that id.
   */
  end(headers: Headers, id: string): Promise<"ok" | "no_session" | "sign_in_again" | "current" | "not_found">;
  endOthers(headers: Headers): Promise<{ readonly ended: readonly string[] } | "no_session">;
};
