// The accounts contract (../accounts) over the server's internal API, through Eden Treaty on the type the server
// generates from its routes (apps/api/internal/app.d.ts, exported as `@unset-sh/api/app`). Server-side only: the session token travels as a bearer header, never a
// cookie, so backend's Origin rule for cookies does not apply. Backend's problem codes become catalog codes
// here, and a backend that cannot be reached or answers out of contract is `service.unavailable`.
import { AppError, type ErrorCode } from "../../errors/index.ts";
import { type Accounts, type EmailStatus, isSessionToken } from "../accounts/index.ts";
import { createCards } from "./cards.ts";
import { createChat } from "./chat.ts";
import { type Api, type BackendClient, type BackendTls, createBackendClient } from "./client.ts";
import { createNotifications } from "./notifications.ts";
import { createPictures } from "./pictures.ts";
import { createProfile } from "./profile.ts";
import { createRelationships } from "./relationships.ts";
import { call, type CodesOf, mapped, refusal } from "./responses.ts";
import { createSearch } from "./search.ts";
import { createSecurity } from "./security.ts";

export { type BackendTls, mutualTlsFetch } from "./client.ts";

type StartCodes = CodesOf<Api["auth"]["sign-in"]["atproto"]["post"]>;
type CompleteCodes = CodesOf<Api["auth"]["sign-in"]["atproto"]["callback"]["post"]>;
type EmailCodes = CodesOf<Api["me"]["email"]["check"]["post"]>;

/**
 * The server's codes for each operation, as the catalog's. Each table names exactly the codes the server's type
 * declares for it (`satisfies`), so a code added to or dropped from a route fails web's type check until it is mapped
 * here. A code the server sends outside its own contract is still unavailable at run time.
 */
const START = {
  handle_unverified: "login.handle_unverified",
  handle_not_found: "login.handle_not_found",
  identity_unavailable: "login.identity_unavailable",
  pds_unreachable: "login.pds_unreachable",
  failed: "login.failed",
  invalid_request: "login.handle_invalid",
} as const satisfies Record<StartCodes, ErrorCode>;
const COMPLETE = {
  consent_denied: "login.consent_denied",
  expired: "login.expired",
  state_mismatch: "login.state_mismatch",
  account_mismatch: "login.account_mismatch",
  pds_unreachable: "login.pds_unreachable",
  failed: "login.failed",
  scope_missing: "login.scope_insufficient",
  invalid_request: "login.expired",
} as const satisfies Record<CompleteCodes, ErrorCode>;
const EMAIL = {
  no_session: "login.session_ended",
  pds_unreachable: "email.unavailable",
  invalid_request: "email.unavailable",
  failed: "email.unavailable",
} as const satisfies Record<EmailCodes, ErrorCode>;

/** Both session responses publish four-digit-year UTC Date.toISOString() values. Reject missing, malformed or
 * elapsed expiry before replacing a session; cookie 2.0.2 also refuses years above 9999 during serialization. */
function futureExpiry(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 24) return false;
  const date = new Date(value);
  return date.getTime() > Date.now() && date.toISOString() === value;
}

const EMAIL_STATUSES: ReadonlySet<unknown> = new Set<EmailStatus>(["confirmed", "unconfirmed", "unknown"]);
/** Eden does not check an answer against the route's schema, so a status outside it is out of contract. */
const isEmailStatus = (value: unknown): value is EmailStatus => EMAIL_STATUSES.has(value);

export function createBackendAccounts(options: {
  readonly url: string;
  readonly tls?: BackendTls;
  readonly fetcher?: typeof fetch;
}): Accounts {
  const client: BackendClient = createBackendClient(options);
  const { api, as } = client;

  return {
    oauthClientMetadata: (deadline) =>
      call(async () => {
        const result = await api.auth["oauth-client-metadata"].get({
          fetch: { signal: deadline },
        });
        if (result.error) throw new AppError("service.unavailable");
        return JSON.stringify(result.data);
      }),

    startSignIn: (handle, nonce, deadline) =>
      call(async () => {
        const result = await api.auth["sign-in"].atproto.post({ handle, nonce }, { fetch: { signal: deadline } });
        if (result.error) return mapped(result.error, START);
        return { ok: true, url: result.data.url };
      }),

    completeSignIn: (query, nonce, userAgent, deadline) =>
      call(async () => {
        // The member's browser's User-Agent goes as this call's own, which backend keeps with the session.
        const result = await api.auth["sign-in"].atproto.callback.post(
          { query, nonce },
          {
            fetch: { signal: deadline },
            ...(userAgent ? { headers: { "user-agent": userAgent } } : {}),
          },
        );
        if (result.error) return mapped(result.error, COMPLETE);
        const { sessionToken, expiresAt } = result.data;
        if (!isSessionToken(sessionToken) || !futureExpiry(expiresAt)) throw new AppError("service.unavailable");
        return { ok: true, token: sessionToken, expiresAt };
      }),

    signOut: (token, deadline) =>
      call(async () => {
        const result = await api.auth["sign-out"].post(undefined, as(token, deadline));
        if (!result.error) return "ok";
        if (result.error.status === 401) return "ended";
        // Backend's own 503 (the grant could not be ended) and a backend that did not answer: both may be tried again.
        if (result.error.status === 503) return refusal("logout.failed");
        throw new AppError("service.unavailable");
      }),

    memberOf: (token, deadline) =>
      call(async () => {
        const result = await api.me.session.get(as(token, deadline));
        if (!result.error) {
          const { did, expiresAt, email, legal } = result.data;
          if (!futureExpiry(expiresAt) || !isEmailStatus(email)) throw new AppError("service.unavailable");
          return { did, expiresAt, email, legal };
        }
        if (result.error.status === 401) return null;
        throw new AppError("service.unavailable");
      }),

    signInServer: (token, deadline) =>
      call(async () => {
        const result = await api.me["sign-in-server"].get(as(token, deadline));
        return result.error ? null : result.data.server;
      }),

    acceptLegal: (token, versions, deadline) =>
      call(async () => {
        const result = await api.me.legal.put(versions, as(token, deadline));
        if (!result.error) return { ok: true };
        if (result.error.status === 401) return refusal("login.session_ended", true);
        throw new AppError("service.unavailable");
      }),

    checkEmail: (token, deadline) =>
      call(async () => {
        const result = await api.me.email.check.post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, EMAIL);
        if (!isEmailStatus(result.data.email)) throw new AppError("service.unavailable");
        return { ok: true, email: result.data.email };
      }),

    ...createNotifications(client),
    ...createSearch(client),
    ...createPictures(client),
    ...createCards(client),
    ...createProfile(client),
    ...createRelationships(client),
    ...createChat(client),
    ...createSecurity(client),
  };
}
