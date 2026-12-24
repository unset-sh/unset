import { AppError, type ErrorCode } from "../../errors/index.ts";
import { isSessionToken, type EmailStatus, type LegalVersions } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, codeOf, type CodesOf, mapped, refusal } from "./responses.ts";

type StartCodes = CodesOf<Api["auth"]["sign-in"]["atproto"]["post"]>;
type SignUpCodes = CodesOf<Api["auth"]["sign-up"]["atproto"]["post"]>;
type ReconnectCodes = CodesOf<Api["me"]["reconnect"]["post"]>;
type CompleteCodes = CodesOf<Api["auth"]["sign-in"]["atproto"]["callback"]["post"]>;
type EmailCodes = CodesOf<Api["me"]["email"]["check"]["post"]>;

/** The server's codes for each operation, as the catalog's; `satisfies` makes a code added to or dropped from a route fail the type check until mapped. */
const START = {
  handle_unverified: "login.handle_unverified",
  handle_not_found: "login.handle_not_found",
  identity_unavailable: "login.identity_unavailable",
  pds_unreachable: "login.pds_unreachable",
  failed: "login.failed",
  sign_up_closed: "login.sign_up_closed",
  already_signed_in: "login.already_signed_in",
  invalid_request: "login.handle_invalid",
} as const satisfies Record<StartCodes, ErrorCode>;
const SIGN_UP = { ...START, invalid_request: "login.failed" } as const satisfies Record<SignUpCodes, ErrorCode>;
const RECONNECT = {
  ...SIGN_UP,
  no_session: "login.session_ended",
} as const satisfies Record<ReconnectCodes, ErrorCode>;
const COMPLETE = {
  consent_denied: "login.consent_denied",
  expired: "login.expired",
  state_mismatch: "login.state_mismatch",
  account_mismatch: "login.account_mismatch",
  deleting: "login.deleting",
  other_account: "login.other_account",
  replaced: "login.replaced",
  pds_unreachable: "login.pds_unreachable",
  failed: "login.failed",
  scope_missing: "login.scope_insufficient",
  spaces_unsupported: "login.spaces_unsupported",
  invalid_request: "login.expired",
} as const satisfies Record<CompleteCodes, ErrorCode>;
const EMAIL = {
  no_session: "login.session_ended",
  session_ended: "login.reconnect",
  pds_unreachable: "email.unavailable",
  invalid_request: "email.unavailable",
  failed: "email.unavailable",
} as const satisfies Record<EmailCodes, ErrorCode>;

/** Both session responses publish four-digit-year UTC Date.toISOString() values. Reject missing, malformed or
 * elapsed expiry before replacing a session; the cookie serializer also refuses years above 9999. */
function futureExpiry(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 24) return false;
  const date = new Date(value);
  return date.getTime() > Date.now() && date.toISOString() === value;
}

const EMAIL_STATUSES: ReadonlySet<unknown> = new Set<EmailStatus>(["confirmed", "unconfirmed", "unknown"]);
/** Eden does not check an answer against the route's schema, so a status outside it is out of contract. */
const isEmailStatus = (value: unknown): value is EmailStatus => EMAIL_STATUSES.has(value);

export function createSession(client: BackendClient) {
  const { api, as } = client;
  /**
   * `as`, for a call that can be the first with a session: it says which browser the session came from, by its nonce, or
   * that this has none (the API's `BROWSER_NONCE_HEADER`). Every other call comes after the gate's `memberOf`.
   */
  const fromBrowser = (token: string, nonce: string | null, deadline: AbortSignal) => {
    const { headers, fetch } = as(token, deadline);
    return { headers: { ...headers, "browser-nonce": nonce ?? "none" }, fetch };
  };
  return {
    /** The authoritative public OAuth registration document, already JSON; no browser credentials are sent. */
    oauthClientMetadata: (deadline: AbortSignal) =>
      call(async () => {
        const result = await api.auth["oauth-client-metadata"].get({
          fetch: { signal: deadline },
        });
        if (result.error) throw new AppError("service.unavailable");
        return JSON.stringify(result.data);
      }),

    /** unset's did:web document, already JSON, or null where unset has no service identity. */
    serviceDidDocument: (deadline: AbortSignal) =>
      call(async () => {
        const result = await api.auth["service-did-document"].get({ fetch: { signal: deadline } });
        if (result.error?.status === 404) return null;
        if (result.error) throw new AppError("service.unavailable");
        return JSON.stringify(result.data);
      }),

    /** The DID of a live session, when it ends unless used again, whether the member's email is confirmed, and the
     * legal versions they last agreed to (null: never), or null for none. Throws an AppError when backend cannot answer.
     * With `use` false the question is no use of the session, whose end stays (the API's `SESSION_USE`). `nonce`: this
     * browser's, null when it has none; `unfinished` when the session is new and was made for another. */
    memberOf: (token: string, nonce: string | null, deadline: AbortSignal, use = true) =>
      call(async () => {
        const { headers, fetch } = fromBrowser(token, nonce, deadline);
        const result = await api.me.session.get({
          headers: { ...headers, ...(use ? {} : { "session-use": "none" }) },
          fetch,
        });
        if (!result.error) {
          const { did, expiresAt, email, legal } = result.data;
          if (!futureExpiry(expiresAt) || !isEmailStatus(email)) throw new AppError("service.unavailable");
          return { did, expiresAt, email, legal };
        }
        if (result.error.status === 401)
          return new Headers(result.headers).get("sign-in") === "unfinished" ? "unfinished" : null;
        throw new AppError("service.unavailable");
      }),

    /** The origin of the server that holds the member's account (their OAuth issuer), or null when unknown. */
    signInServer: (token: string, deadline: AbortSignal) =>
      call(async () => {
        const result = await api.me["sign-in-server"].get(as(token, deadline));
        return result.error ? null : result.data.server;
      }),

    /** The authorization server's URL for `handle`, bound to this browser's `nonce`. `held`: the session it has. */
    startSignIn: (handle: string, nonce: string, deadline: AbortSignal, held?: string) =>
      answer(
        () =>
          api.auth["sign-in"].atproto.post(
            { handle, nonce },
            held === undefined ? { fetch: { signal: deadline } } : as(held, deadline),
          ),
        START,
        (data) => ({ url: data.url }),
      ),

    /** A new account at the deployment's sign-up server; the same callback signs it in. */
    startSignUp: (nonce: string, deadline: AbortSignal) =>
      answer(
        () => api.auth["sign-up"].atproto.post({ nonce }, { fetch: { signal: deadline } }),
        SIGN_UP,
        (data) => ({ url: data.url }),
      ),

    /** The member's own authorization server, for a new grant; the same callback answers this same session. */
    startReconnect: (token: string, nonce: string, deadline: AbortSignal) =>
      answer(
        () => api.me.reconnect.post({ nonce }, as(token, deadline)),
        RECONNECT,
        (data) => ({ url: data.url }),
      ),

    /**
     * The opaque token and expiry for the callback's `query`, when `nonce` is the one the sign-in started with. Any other,
     * or none, ends that sign-in.
     * `browser.userAgent`: the member's browser's, named with the session so Settings › Security can tell it apart.
     * `browser.address`: the address the sign-in came from, where web knows the visitor's own.
     * `browser.held`: the session token it already has: while that is another account's, the sign-in is refused.
     */
    completeSignIn: (
      query: string,
      nonce: string | null,
      {
        userAgent,
        address,
        held,
      }: { readonly userAgent: string | null; readonly address: string | null; readonly held: string | null },
      deadline: AbortSignal,
    ) =>
      call(async () => {
        // The member's browser's User-Agent goes as this call's own; backend keeps its name with the session.
        const result = await api.auth["sign-in"].atproto.callback.post(
          { query, ...(nonce === null ? {} : { nonce }), ...(address === null ? {} : { address }) },
          {
            fetch: { signal: deadline },
            headers: {
              ...(userAgent ? { "user-agent": userAgent } : {}),
              ...(held !== null && isSessionToken(held) ? fromBrowser(held, nonce, deadline).headers : {}),
            },
          },
        );
        if (result.error) return mapped(result.error, COMPLETE);
        const { sessionToken, expiresAt } = result.data;
        if (!isSessionToken(sessionToken) || !futureExpiry(expiresAt)) throw new AppError("service.unavailable");
        return { ok: true as const, token: sessionToken, expiresAt };
      }),

    /**
     * Ends the sign-ins this browser has open in other tabs, so none signs it in again. `held`: the session it has.
     * Throws when nobody knows whether they are over.
     */
    endSignIns: (nonce: string, deadline: AbortSignal, held?: string) =>
      call(async () => {
        const result = await api.auth["sign-in"].atproto.end.post(
          { nonce },
          held === undefined ? { fetch: { signal: deadline } } : fromBrowser(held, nonce, deadline),
        );
        if (result.error) throw new AppError("service.unavailable");
      }),

    /** Ends this session only; `ended` when there was none to end. */
    signOut: (token: string, nonce: string | null, deadline: AbortSignal) =>
      call(async () => {
        const result = await api.auth["sign-out"].post(undefined, fromBrowser(token, nonce, deadline));
        if (!result.error) return "ok";
        if (result.error.status === 401) return "ended";
        // Only the API's own 503 says the session is still there; Eden's 503 for a lost answer has no code, and nobody knows.
        if (result.error.status === 503 && codeOf(result.error) === "failed") return refusal("logout.failed");
        throw new AppError("service.unavailable");
      }),

    /** Records that the member agreed to these versions now. */
    acceptLegal: (token: string, versions: LegalVersions, deadline: AbortSignal) =>
      call(async () => {
        const result = await api.me.legal.put(versions, as(token, deadline));
        if (!result.error) return { ok: true as const };
        if (result.error.status === 401) return refusal("login.session_ended", true);
        throw new AppError("service.unavailable");
      }),

    /** Asks the member's sign-in server again, now, whether their email is confirmed. */
    checkEmail: (token: string, deadline: AbortSignal) =>
      call(async () => {
        const result = await api.me.email.check.post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, EMAIL);
        if (!isEmailStatus(result.data.email)) throw new AppError("service.unavailable");
        return { ok: true as const, email: result.data.email };
      }),
  };
}
