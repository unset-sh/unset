// The accounts contract (../accounts) over the server's internal API, through Eden Treaty on the type the server
// generates from its routes (apps/api/internal/app.d.ts, exported as `@unset-sh/api/app`). Server-side only: the session token travels as a bearer header, never a
// cookie, so backend's Origin rule for cookies does not apply. Backend's problem codes become catalog codes
// here, and a backend that cannot be reached or answers out of contract is `service.unavailable`.
// Eden Treaty 2.0.0-rc.1 (node_modules/@elysia/eden/dist/treaty2): every call answers `{ data, error }`,
// with `error.status` and `error.value` typed per status. A fetch that fails (backend down, the deadline) does not
// reject: it answers status 503 with the thrown error as its value, which carries no code, so it is unavailable here.
import { treaty } from "@elysia/eden";
import { isOwnedKind } from "../../card-board/cards.ts";
import { AppError, type ErrorCode } from "../../errors/index.ts";
import { CHAT_SETUP } from "../../shell/nav.ts";
import {
  type Accounts,
  type Device,
  type DocumentDraft,
  type EmailStatus,
  isSessionToken,
  type NotificationPage,
  type Passkey,
  type ProfileField,
  type Refusal,
  type SearchField,
} from "../accounts/index.ts";
import type { App } from "@unset-sh/api/app";

/**
 * The problem codes a route's refusals can carry, read from the server's type, so a new or dropped code fails here.
 * `untrusted_origin` is left out: web sends the session as a bearer header and no cookie, so the server's Origin rule
 * for cookies never applies, and that answer is out of contract, unavailable like any other.
 */
type CodesOf<Route> = Route extends { response: infer Responses }
  ? Exclude<Extract<Responses[keyof Responses], { readonly code: string }>["code"], "untrusted_origin">
  : never;
type Api = App["~Routes"];
type StartCodes = CodesOf<Api["auth"]["sign-in"]["atproto"]["post"]>;
type CompleteCodes = CodesOf<Api["auth"]["sign-in"]["atproto"]["callback"]["post"]>;
type ProfileCodes = CodesOf<Api["me"]["profile"]["get"]> | CodesOf<Api["me"]["profile"]["patch"]>;
type PublicProfileCodes = CodesOf<Api["users"][":actor"]["profile"]["get"]>;
type LibraryImageCodes =
  CodesOf<Api["users"][":actor"]["images"][":rkey"][":cid"]["get"]> | CodesOf<Api["users"][":actor"]["avatar"]["get"]>;
type SearchChoiceCodes = CodesOf<Api["me"]["discoverability"]["get"]> | CodesOf<Api["me"]["discoverability"]["put"]>;
type ListingCodes = CodesOf<Api["discoverable-profiles"]["get"]>;
type PageCodes = CodesOf<Api["me"]["page"]["get"]> | CodesOf<Api["me"]["page"]["patch"]>;
type PreferencesCodes = CodesOf<Api["me"]["preferences"]["get"]> | CodesOf<Api["me"]["preferences"]["patch"]>;
type GraphCodes =
  | CodesOf<Api["users"][":actor"]["relationship"]["get"]>
  | CodesOf<Api["users"][":actor"][":kind"]["put"]>
  | CodesOf<Api["users"][":actor"][":kind"]["delete"]>
  | CodesOf<Api["me"]["inbox"]["get"]>
  | CodesOf<Api["me"]["inbox"]["answers"]["post"]>
  | CodesOf<Api["users"][":actor"]["block"]["put"]>
  | CodesOf<Api["users"][":actor"]["block"]["delete"]>
  | CodesOf<Api["users"][":actor"]["mute"]["put"]>
  | CodesOf<Api["users"][":actor"]["mute"]["delete"]>
  | CodesOf<Api["me"]["hidden"]["get"]>
  | CodesOf<Api["me"]["chosen"]["get"]>
  | CodesOf<Api["users"][":actor"]["identity"]["get"]>
  | CodesOf<Api["me"]["chosen"]["put"]>;
type ReportCodes = CodesOf<Api["reports"]["post"]>;
type DocumentCodes =
  | CodesOf<Api["me"]["page"]["documents"]["get"]>
  | CodesOf<Api["me"]["page"]["documents"]["patch"]>
  | CodesOf<Api["me"]["page"]["cards"][":rkey"]["visibility"]["put"]>;
type PictureCodes =
  | CodesOf<Api["me"]["pictures"]["get"]>
  | CodesOf<Api["me"]["pictures"]["post"]>
  | CodesOf<Api["me"]["pictures"][":file"]["delete"]>;
type LibraryDraftCodes = CodesOf<Api["me"]["images"]["from-library"]["post"]>;
type PasskeyCodes =
  | CodesOf<Api["me"]["passkeys"]["get"]>
  | CodesOf<Api["me"]["passkeys"]["post"]>
  | CodesOf<Api["me"]["passkey-registrations"]["post"]>
  | CodesOf<Api["me"]["passkeys"][":id"]["patch"]>
  | CodesOf<Api["me"]["passkeys"][":id"]["delete"]>
  | CodesOf<Api["me"]["passkey-assertions"]["options"]["post"]>
  | CodesOf<Api["me"]["passkey-assertions"]["post"]>;
type ConfirmCodes =
  | CodesOf<Api["me"]["confirmation-methods"]["get"]>
  | CodesOf<Api["me"]["authenticator-registrations"]["post"]>
  | CodesOf<Api["me"]["authenticator"]["put"]>
  | CodesOf<Api["me"]["authenticator"]["delete"]>
  | CodesOf<Api["me"]["backup-codes"]["post"]>
  | CodesOf<Api["me"]["security-email-registrations"]["post"]>
  | CodesOf<Api["me"]["security-email"]["put"]>
  | CodesOf<Api["me"]["security-email"]["delete"]>
  | CodesOf<Api["me"]["confirmation-codes"]["post"]>
  | CodesOf<Api["me"]["confirmations"]["post"]>;
type ChatTicketCodes = CodesOf<Api["me"]["chat"]["tickets"]["post"]>;
type ChatPasskeyCodes =
  CodesOf<Api["me"]["chat"]["passkeys"]["get"]> | CodesOf<Api["me"]["chat"]["passkeys"][":id"]["delete"]>;
type ChatHistoryCodes = CodesOf<Api["me"]["chat"]["history"]["delete"]>;
type ImageCodes = CodesOf<Api["me"]["images"]["post"]>;
type ImageAnswer = Api["me"]["images"]["post"]["response"][201];
type DeviceCodes = CodesOf<Api["me"]["sessions"]["get"]> | CodesOf<Api["me"]["sessions"][":id"]["delete"]>;
type AccountDeleteCodes = CodesOf<Api["me"]["account"]["delete"]>;
type NotificationCodes =
  | CodesOf<Api["me"]["notifications"]["get"]>
  | CodesOf<Api["me"]["notifications"]["seen"]["post"]>
  | CodesOf<Api["me"]["notifications"]["dismissals"]["post"]>;
type SearchCodes = CodesOf<Api["search"]["web"]["get"]>;
type PeopleCodes = CodesOf<Api["search"]["people"]["get"]>;
type EmailCodes = CodesOf<Api["me"]["email"]["check"]["post"]>;

/** A save's entry as the request's body takes it, a content entry's list copied into one the body may own. */
function documentBody(document: DocumentDraft) {
  if (!("content" in document)) return document;
  const { content } = document;
  switch (content.kind) {
    case "links":
      return {
        ...document,
        content: { ...content, items: [...content.items] },
      };
    case "contact":
      return {
        ...document,
        content: { ...content, buttons: [...content.buttons] },
      };
    case "skills":
      return {
        ...document,
        content: { ...content, items: [...content.items] },
      };
    case "projects":
      return {
        ...document,
        content: { ...content, items: [...content.items] },
      };
    case "pictures":
      return {
        ...document,
        content: { ...content, images: [...content.images] },
      };
    case "code":
    case "article":
      return { ...document, content };
  }
}

const refusal = (code: ErrorCode, sessionEnded = false): Refusal =>
  sessionEnded ? { ok: false, code, sessionEnded: true } : { ok: false, code };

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
const PROFILE = {
  session_ended: "login.session_ended",
  no_session: "login.session_ended",
  scope_missing: "login.scope_insufficient",
  pds_unreachable: "profile.pds_unavailable",
  failed: "profile.pds_unavailable",
  text_invalid: "profile.invalid",
  text_too_long: "profile.too_long",
  invalid_request: "profile.invalid",
  conflict: "profile.conflict",
  record_invalid: "profile.invalid",
  forbidden: "profile.forbidden",
  authorization_unavailable: "service.unavailable",
  // A chosen avatar's draft expired, or the draft store did not answer: upload it again.
  image_draft_missing: "picture.unavailable",
  image_too_large: "picture.too_large",
  drafts_unavailable: "picture.unavailable",
} as const satisfies Record<ProfileCodes, ErrorCode>;
const PUBLIC_PROFILE = {
  not_found: "http.not_found",
  authorization_unavailable: "service.unavailable",
  pds_unreachable: "service.unavailable",
  failed: "service.unavailable",
  invalid_request: "http.not_found",
} as const satisfies Record<PublicProfileCodes, ErrorCode>;
const LIBRARY_IMAGE = {
  not_found: "http.not_found",
  pds_unreachable: "service.unavailable",
  failed: "service.unavailable",
  invalid_request: "http.not_found",
} as const satisfies Record<LibraryImageCodes, ErrorCode>;
const PAGE = {
  session_ended: "login.session_ended",
  no_session: "login.session_ended",
  scope_missing: "login.scope_insufficient",
  forbidden: "profile.forbidden",
  conflict: "privacy.conflict",
  record_invalid: "profile.invalid",
  invalid_request: "profile.invalid",
  pds_unreachable: "privacy.unavailable",
  failed: "privacy.unavailable",
  authorization_unavailable: "privacy.unavailable",
} as const satisfies Record<PageCodes, ErrorCode>;
const PREFERENCES = {
  session_ended: "login.session_ended",
  no_session: "login.session_ended",
  scope_missing: "privacy.sign_in_again",
  forbidden: "profile.forbidden",
  invalid_request: "profile.invalid",
  pds_unreachable: "privacy.unavailable",
  failed: "privacy.unavailable",
  authorization_unavailable: "privacy.unavailable",
} as const satisfies Record<PreferencesCodes, ErrorCode>;
const GRAPH = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "login.scope_insufficient",
  forbidden: "profile.forbidden",
  untrusted_origin: "profile.forbidden",
  invalid_request: "graph.unavailable",
  self: "graph.unavailable",
  inbox_missing: "graph.inbox_missing",
  blocked: "graph.blocked",
  requests_closed: "graph.requests_closed",
  not_found: "http.not_found",
  failed: "graph.unavailable",
  pds_unreachable: "graph.unavailable",
  authorization_unavailable: "graph.unavailable",
} as const satisfies Record<GraphCodes, ErrorCode>;

const REPORT = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "report.sign_in_again",
  forbidden: "profile.forbidden",
  invalid_request: "report.unavailable",
  self: "report.unavailable",
  failed: "report.unavailable",
  pds_unreachable: "report.unavailable",
  authorization_unavailable: "report.unavailable",
  reports_unavailable: "report.unavailable",
} as const satisfies Record<ReportCodes, ErrorCode>;
const SEARCH_CHOICES = {
  no_session: "login.session_ended",
  forbidden: "profile.forbidden",
  // Turning a listing on records the page's level first; that failed and nothing was saved.
  authorization_unavailable: "discoverability.unavailable",
  text_invalid: "profile.invalid",
  text_too_long: "profile.too_long",
  invalid_request: "profile.invalid",
  failed: "discoverability.unavailable",
} as const satisfies Record<SearchChoiceCodes, ErrorCode>;
/** Every listing refusal leaves robots.txt and the sitemap unbuilt: the routes answer 503. */
const LISTING = {
  invalid_request: "service.unavailable",
  failed: "service.unavailable",
} as const satisfies Record<ListingCodes, ErrorCode>;
const DOCUMENT = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "profile.sign_in_again",
  forbidden: "profile.forbidden",
  authorization_unavailable: "service.unavailable",
  pds_unreachable: "profile.pds_unavailable",
  failed: "profile.pds_unavailable",
  invalid_request: "profile.invalid",
  // A card's level: the card changed since the editor read it, or is gone.
  conflict: "profile.conflict",
  not_found: "profile.conflict",
  record_invalid: "profile.invalid",
} as const satisfies Record<DocumentCodes, ErrorCode>;
const PICTURES = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "profile.sign_in_again",
  forbidden: "profile.forbidden",
  authorization_unavailable: "service.unavailable",
  pds_unreachable: "pictures.unavailable",
  failed: "pictures.unavailable",
  not_found: "pictures.not_found",
  conflict: "pictures.changed",
  card_kept: "pictures.in_text",
  record_invalid: "pictures.unavailable",
  // A picture draft expired before it was kept: add it again.
  image_draft_missing: "picture.unavailable",
  unavailable: "pictures.unavailable",
  invalid_request: "pictures.not_found",
} as const satisfies Record<PictureCodes, ErrorCode>;
const LIBRARY_DRAFT = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  forbidden: "picture.forbidden",
  authorization_unavailable: "picture.unavailable",
  uploads_off: "picture.off",
  invalid_request: "pictures.not_found",
  not_found: "pictures.not_found",
  unsupported: "picture.unsupported",
  animated: "picture.animated",
  unreadable: "picture.unreadable",
  too_detailed: "picture.too_detailed",
  refused: "picture.refused",
  too_many: "picture.too_many",
  busy: "picture.busy",
  unavailable: "picture.unavailable",
  failed: "picture.unavailable",
} as const satisfies Record<LibraryDraftCodes, ErrorCode>;
const IMAGES = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  forbidden: "picture.forbidden",
  authorization_unavailable: "picture.unavailable",
  uploads_off: "picture.off",
  payload_too_large: "picture.too_large",
  too_large: "picture.too_large",
  invalid_request: "picture.unsupported",
  unsupported: "picture.unsupported",
  animated: "picture.animated",
  unreadable: "picture.unreadable",
  too_detailed: "picture.too_detailed",
  refused: "picture.refused",
  too_many: "picture.too_many",
  busy: "picture.busy",
  unavailable: "picture.unavailable",
  failed: "picture.unavailable",
} as const satisfies Record<ImageCodes, ErrorCode>;
const PASSKEY = {
  no_session: "login.session_ended",
  forbidden: "security.forbidden",
  authorization_unavailable: "security.unavailable",
  sign_in_again: "security.sign_in_again",
  ceremony_expired: "security.expired",
  passkey_refused: "security.refused",
  invalid_request: "security.invalid",
  not_found: "security.not_found",
  failed: "security.unavailable",
  passkey_required: "security.passkey_required",
  passkey_missing: "security.passkey_missing",
} as const satisfies Record<PasskeyCodes, ErrorCode>;
const CONFIRM = {
  no_session: "login.session_ended",
  forbidden: "security.forbidden",
  authorization_unavailable: "security.unavailable",
  sign_in_again: "security.sign_in_again",
  passkey_required: "security.passkey_required",
  invalid_request: "security.code_refused",
  code_refused: "security.code_refused",
  code_expired: "security.code_expired",
  locked: "security.locked",
  too_soon: "security.too_soon",
  not_found: "security.not_found",
  already_set: "security.already_set",
  method_missing: "security.method_missing",
  mail_unavailable: "security.mail_unavailable",
  mail_failed: "security.mail_failed",
  failed: "security.unavailable",
} as const satisfies Record<ConfirmCodes, ErrorCode>;
const CHAT_TICKET = {
  no_session: "login.session_ended",
  passkey_required: "security.passkey_required",
  passkey_missing: "security.passkey_missing",
  chat_closed: "chat.closed",
  chat_unavailable: "chat.unavailable",
  // web checks the state's form before asking, so either is the API out of step: chat cannot open now.
  invalid_request: "chat.unavailable",
  failed: "chat.unavailable",
} as const satisfies Record<ChatTicketCodes, ErrorCode>;
const CHAT_PASSKEY = {
  no_session: "login.session_ended",
  passkey_required: "security.passkey_required",
  not_found: "security.not_found",
  // web sends only an id the list gave, so a refused one is the passkey gone.
  invalid_request: "security.not_found",
  chat_unavailable: "chat.unavailable",
  failed: "chat.unavailable",
} as const satisfies Record<ChatPasskeyCodes, ErrorCode>;
const CHAT_HISTORY = {
  no_session: "login.session_ended",
  passkey_required: "security.passkey_required",
  // Only a passkey confirms this, so a member with other ways but no passkey is told to add one.
  passkey_missing: "chat.history_needs_passkey",
  not_found: "chat.no_history",
  // web sends no body, so a refused request is the API out of step: chat cannot do it now.
  invalid_request: "chat.unavailable",
  chat_unavailable: "chat.unavailable",
  failed: "chat.unavailable",
} as const satisfies Record<ChatHistoryCodes, ErrorCode>;
const DEVICE = {
  no_session: "login.session_ended",
  forbidden: "devices.forbidden",
  authorization_unavailable: "devices.unavailable",
  sign_in_again: "devices.sign_in_again",
  current_session: "devices.current",
  not_found: "devices.not_found",
  invalid_request: "devices.not_found",
  failed: "devices.unavailable",
} as const satisfies Record<DeviceCodes, ErrorCode>;
const ACCOUNT_DELETE = {
  no_session: "login.session_ended",
  forbidden: "account.forbidden",
  sign_in_again: "account.sign_in_again",
  passkey_required: "security.passkey_required",
  authorization_unavailable: "account.unavailable",
  // A step of the erasure did not finish; trying again is safe (apps/api domains/account/erasure.ts).
  failed: "account.delete_failed",
  records_failed: "account.records_failed",
  // Web sends only the one `records` value the route takes, so it never gets this.
  invalid_request: "account.unavailable",
} as const satisfies Record<AccountDeleteCodes, ErrorCode>;
const NOTIFICATIONS = {
  no_session: "login.session_ended",
  forbidden: "notifications.forbidden",
  authorization_unavailable: "notifications.unavailable",
  invalid_request: "http.bad_request",
  failed: "notifications.unavailable",
} as const satisfies Record<NotificationCodes, ErrorCode>;
const SEARCH = {
  no_session: "login.session_ended",
  search_unavailable: "search.unavailable",
  invalid_request: "http.bad_request",
  failed: "search.unavailable",
} as const satisfies Record<SearchCodes, ErrorCode>;
const PEOPLE = {
  no_session: "login.session_ended",
  search_unavailable: "people.unavailable",
  invalid_request: "http.bad_request",
  failed: "people.unavailable",
} as const satisfies Record<PeopleCodes, ErrorCode>;
const EMAIL = {
  no_session: "login.session_ended",
  pds_unreachable: "email.unavailable",
  invalid_request: "email.unavailable",
  failed: "email.unavailable",
} as const satisfies Record<EmailCodes, ErrorCode>;
/** The codes after which the session cannot be used again: the cookie goes and the member signs in. */
const ENDED = new Set(["no_session", "session_ended"]);

/** The problem code of a refusal, or null when the body is not one of backend's problem documents. */
function codeOf(error: { value: unknown }): string | null {
  const value = error.value as { code?: unknown } | null;
  return typeof value?.code === "string" ? value.code : null;
}

const FIELDS: ReadonlySet<string> = new Set<ProfileField>(["displayName", "description"]);
const SEARCH_FIELDS: ReadonlySet<string> = new Set<SearchField>(["title", "description"]);

/** The field a refusal names (its problem's `field` member) from `fields`, or null when it names none of them. */
function fieldOf<F extends string>(error: { value: unknown }, fields: ReadonlySet<string>): F | null {
  const value = error.value as { field?: unknown } | null;
  return typeof value?.field === "string" && fields.has(value.field) ? (value.field as F) : null;
}

/** A refusal for `error` from `table`, or unavailable for anything outside it. */
function mapped(error: { value: unknown }, table: Readonly<Record<string, ErrorCode>>): Refusal {
  const code = codeOf(error);
  const known = code !== null && Object.hasOwn(table, code) ? table[code] : undefined;
  if (known === undefined) throw new AppError("service.unavailable");
  return refusal(known, code !== null && ENDED.has(code));
}

/** Whether `value` is a draft as POST /me/images answers it (apps/api src/modules/images/model.ts `DraftBody`). */
function isDraft(value: unknown): value is ImageAnswer {
  if (typeof value !== "object" || value === null) return false;
  const { id, width, height } = value as Record<string, unknown>;
  const side = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 2560;
  return (
    typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) && side(width) && side(height)
  );
}

/** Runs one call; anything that throws on the way (a body Eden cannot read) is `service.unavailable`, cause kept. */
async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    throw new AppError("service.unavailable", { cause });
  }
}

/** PEM text for mutual TLS with backend: web's client certificate and key, and the CA that signed backend's. */
export type BackendTls = {
  readonly cert: string;
  readonly key: string;
  readonly ca: string;
};

/**
 * `fetch` that shows web's certificate and trusts only `tls.ca` for backend's (Bun 1.4.5 `fetch` option `tls`,
 * bun-types globals.d.ts `BunFetchRequestInitTLS`: `ca` replaces the public CAs, and the host name is checked
 * against backend's certificate as usual).
 */
export function mutualTlsFetch(tls: BackendTls, base: typeof fetch = fetch): typeof fetch {
  const withTls = (input: RequestInfo | URL, init?: BunFetchRequestInit) =>
    base(input, { ...init, tls: { cert: tls.cert, key: tls.key, ca: tls.ca } });
  return Object.assign(withTls, { preconnect: base.preconnect });
}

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
  const base = options.fetcher ?? fetch;
  const fetcher = options.tls === undefined ? base : mutualTlsFetch(options.tls, base);
  const api = treaty<App>(options.url, {
    fetcher,
    // Eden turns any string that looks like a date into a Date, a display name included, unless told not to.
    parseDate: false,
  });
  const as = (token: string, deadline: AbortSignal) => ({
    headers: { authorization: `Bearer ${token}` },
    fetch: { signal: deadline },
  });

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

    publicProfile: (actor, deadline, token, previewAs) =>
      call(async () => {
        const query = previewAs === undefined ? {} : { as: previewAs };
        const result = await api
          .users({ actor })
          .profile.get(
            token === undefined ? { query, fetch: { signal: deadline } } : { query, ...as(token, deadline) },
          );
        if (result.error) return mapped(result.error, PUBLIC_PROFILE);
        const { cards, restricted, search, ...profile } = result.data;
        if (!cards.every((card) => card.kind !== "text" || card.text.trim() !== "")) {
          throw new AppError("service.unavailable");
        }
        return { ok: true, profile, cards, search, ...(restricted === true ? { restricted } : {}) };
      }),

    libraryImage: ({ did, rkey, cid }, deadline, token) =>
      call(async () => {
        const result = await api
          .users({ actor: did })
          .images({ rkey })({ cid })
          .get(token === undefined ? { fetch: { signal: deadline } } : as(token, deadline));
        if (result.error) return mapped(result.error, LIBRARY_IMAGE);
        // Backend answers application/octet-stream, which Eden reads as an ArrayBuffer.
        if (!(result.data instanceof ArrayBuffer)) throw new AppError("service.unavailable");
        return { ok: true, bytes: result.data };
      }),

    avatarImage: (did, cid, deadline) =>
      call(async () => {
        const result = await api.users({ actor: did }).avatar.get({
          query: cid === undefined ? {} : { cid },
          fetch: { signal: deadline },
        });
        if (result.error) return mapped(result.error, LIBRARY_IMAGE);
        // Backend answers application/octet-stream, which Eden reads as an ArrayBuffer.
        if (!(result.data instanceof ArrayBuffer)) throw new AppError("service.unavailable");
        return { ok: true, bytes: result.data };
      }),

    profile: (token, deadline) =>
      call(async () => {
        const result = await api.me.profile.get(as(token, deadline));
        if (result.error) return mapped(result.error, PROFILE);
        return { ok: true, profile: result.data };
      }),

    editProfile: (token, edit, deadline) =>
      call(async () => {
        const result = await api.me.profile.patch(edit, as(token, deadline));
        if (result.error) {
          const refused = mapped(result.error, PROFILE);
          const field = fieldOf<ProfileField>(result.error, FIELDS);
          return field === null ? refused : { ...refused, field };
        }
        return { ok: true, profile: result.data };
      }),

    visibility: (token, deadline) =>
      call(async () => {
        const result = await api.me.page.get(as(token, deadline));
        if (result.error) return mapped(result.error, PAGE);
        const { visibility, chosen } = result.data;
        return { ok: true, visibility, ...(chosen === undefined ? {} : { chosen }) };
      }),

    relationship: (token, did, deadline) =>
      call(async () => {
        const result = await api.users({ actor: did }).relationship.get(as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        const { follow, friend, blocked, muted } = result.data;
        return { ok: true, follow, friend, blocked, muted };
      }),

    relate: (token, did, kind, ask, deadline) =>
      call(async () => {
        const at = api.users({ actor: did })({ kind });
        const result = ask
          ? await at.put(undefined, as(token, deadline))
          : await at.delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, state: result.data.state };
      }),

    setSafety: (token, did, which, on, deadline) =>
      call(async () => {
        const at = api.users({ actor: did })[which];
        const result = on
          ? await at.put(undefined, as(token, deadline))
          : await at.delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, on: result.data.on };
      }),

    hidden: (token, deadline) =>
      call(async () => {
        const result = await api.me.hidden.get(as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, blocked: result.data.blocked, muted: result.data.muted };
      }),

    report: (token, did, reason, details, deadline) =>
      call(async () => {
        const result = await api.reports.post(
          { subject: did, reason, ...(details === undefined ? {} : { details }) },
          as(token, deadline),
        );
        if (result.error) return mapped(result.error, REPORT);
        return { ok: true };
      }),

    inbox: (token, deadline) =>
      call(async () => {
        const result = await api.me.inbox.get(as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, inbox: result.data };
      }),

    identity: (actor, token, deadline) =>
      call(async () => {
        const result = await api.users({ actor }).identity.get(as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, did: result.data.did, handle: result.data.handle };
      }),

    chosen: (token, deadline) =>
      call(async () => {
        const result = await api.me.chosen.get(as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, members: result.data.members };
      }),

    setChosen: (token, members, deadline) =>
      call(async () => {
        const result = await api.me.chosen.put({ members: [...members] }, as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, members: result.data.members };
      }),

    answer: (token, did, kind, approved, deadline) =>
      call(async () => {
        const result = await api.me.inbox.answers.post(
          { did, kind, answer: approved ? "approved" : "denied" },
          as(token, deadline),
        );
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true };
      }),

    setVisibility: (token, visibility, deadline) =>
      call(async () => {
        const result = await api.me.page.patch({ visibility }, as(token, deadline));
        if (result.error) return mapped(result.error, PAGE);
        return {
          ok: true,
          visibility: result.data.visibility,
          ...(result.data.unmoved === undefined ? {} : { unmoved: result.data.unmoved }),
        };
      }),

    preferences: (token, deadline) =>
      call(async () => {
        const result = await api.me.preferences.get(as(token, deadline));
        if (result.error) return mapped(result.error, PREFERENCES);
        return { ok: true, preferences: result.data };
      }),

    setPreferences: (token, edit, deadline) =>
      call(async () => {
        const result = await api.me.preferences.patch(edit, as(token, deadline));
        if (result.error) return mapped(result.error, PREFERENCES);
        return { ok: true, preferences: result.data };
      }),

    ownCards: (token, deadline) =>
      call(async () => {
        const result = await api.me.page.documents.get(as(token, deadline));
        if (result.error) return mapped(result.error, DOCUMENT);
        // A card of a kind web cannot draw, or without the keys a save names it by, is not a page web can edit safely.
        const { cards } = result.data;
        if (!cards.every((card) => isOwnedKind(card.kind) && card.rkey !== "" && card.cid !== "")) {
          throw new AppError("service.unavailable");
        }
        return { ok: true, cards };
      }),

    pictures: (token, deadline) =>
      call(async () => {
        const result = await api.me.pictures.get(as(token, deadline));
        if (result.error) return mapped(result.error, PICTURES);
        return { ok: true, pictures: result.data.data };
      }),

    addPicture: (token, draft, deadline) =>
      call(async () => {
        const result = await api.me.pictures.post({ draft }, as(token, deadline));
        if (result.error) return mapped(result.error, PICTURES);
        return { ok: true };
      }),

    deletePicture: (token, file, deadline) =>
      call(async () => {
        const result = await api.me.pictures({ file }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, PICTURES);
        return { ok: true };
      }),

    libraryDraft: (token, { rkey, cid }, deadline) =>
      call(async () => {
        const result = await api.me.images["from-library"].post({ rkey, cid }, as(token, deadline));
        if (result.error) return mapped(result.error, LIBRARY_DRAFT);
        return { ok: true, draft: result.data };
      }),

    setCardVisibility: (token, rkey, cid, visibility, deadline) =>
      call(async () => {
        const result = await api.me.page.cards({ rkey }).visibility.put({ cid, visibility }, as(token, deadline));
        if (result.error) return mapped(result.error, DOCUMENT);
        return { ok: true, card: result.data };
      }),

    saveDocuments: (token, documents, deadline) =>
      call(async () => {
        const result = await api.me.page.documents.patch(
          { documents: documents.map(documentBody) },
          as(token, deadline),
        );
        if (result.error) return mapped(result.error, DOCUMENT);
        return { ok: true, save: result.data };
      }),

    // Eden Treaty 2.0.0-rc.1 sends any object body as JSON (dist/chunk-THXYEBIY.mjs: `typeof body == "object"` sets
    // application/json and JSON.stringify), so a picture's bytes would reach the API as "{"0":…}". This one call is
    // made with the same fetch, mutual TLS included, and read against the route's own type.
    uploadImage: (token, picture, deadline) =>
      call(async () => {
        const response = await fetcher(`${options.url.replace(/\/$/, "")}/me/images`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/octet-stream",
          },
          body: picture,
          signal: deadline,
        });
        const value: unknown = await response.json().catch(() => null);
        if (response.status === 201 && isDraft(value)) {
          return {
            ok: true,
            draft: { id: value.id, width: value.width, height: value.height },
          };
        }
        if (response.ok) throw new AppError("service.unavailable");
        return mapped({ value }, IMAGES);
      }),

    searchChoices: (token, deadline) =>
      call(async () => {
        const result = await api.me.discoverability.get(as(token, deadline));
        if (result.error) return mapped(result.error, SEARCH_CHOICES);
        return { ok: true, choices: result.data };
      }),

    setSearchChoices: (token, choices, deadline) =>
      call(async () => {
        const result = await api.me.discoverability.put({ ...choices }, as(token, deadline));
        if (result.error) {
          const refused = mapped(result.error, SEARCH_CHOICES);
          const field = fieldOf<SearchField>(result.error, SEARCH_FIELDS);
          return field === null ? refused : { ...refused, field };
        }
        return { ok: true, choices: result.data };
      }),

    listedMembers: (kind, deadline) =>
      call(async () => {
        const result = await api["discoverable-profiles"].get({ query: { for: kind }, fetch: { signal: deadline } });
        if (result.error) {
          // Every refusal is mapped (LISTING) so a new code fails the type check; each one is a list web cannot use.
          const refused = mapped(result.error, LISTING);
          throw new AppError(refused.code);
        }
        return result.data.data.map((member) => ({ ...member }));
      }),

    passkeys: (token, deadline) =>
      call(async () => {
        const result = await api.me.passkeys.get(as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return {
          ok: true,
          passkeys: result.data.data.map((p): Passkey => ({ ...p })),
        };
      }),

    startPasskey: (token, deadline) =>
      call(async () => {
        const result = await api.me["passkey-registrations"].post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true, registration: result.data };
      }),

    addPasskey: (token, answer, deadline) =>
      call(async () => {
        const result = await api.me.passkeys.post(answer, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true, passkey: result.data };
      }),

    renamePasskey: (token, id, name, deadline) =>
      call(async () => {
        const result = await api.me.passkeys({ id }).patch({ name }, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true, passkey: result.data };
      }),

    removePasskey: (token, id, deadline) =>
      call(async () => {
        const result = await api.me.passkeys({ id }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true };
      }),

    startPasskeyCheck: (token, deadline) =>
      call(async () => {
        const result = await api.me["passkey-assertions"].options.post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true, check: result.data };
      }),

    checkPasskey: (token, answer, deadline) =>
      call(async () => {
        const result = await api.me["passkey-assertions"].post(answer, as(token, deadline));
        if (result.error) return mapped(result.error, PASSKEY);
        return { ok: true };
      }),

    confirmMethods: (token, deadline) =>
      call(async () => {
        const result = await api.me["confirmation-methods"].get(as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true, methods: result.data };
      }),

    startAuthenticator: (token, deadline) =>
      call(async () => {
        const result = await api.me["authenticator-registrations"].post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true, ...result.data };
      }),

    finishAuthenticator: (token, code, deadline) =>
      call(async () => {
        const result = await api.me.authenticator.put({ code }, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    removeAuthenticator: (token, deadline) =>
      call(async () => {
        const result = await api.me.authenticator.delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    newBackupCodes: (token, deadline) =>
      call(async () => {
        const result = await api.me["backup-codes"].post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true, backupCodes: result.data.backupCodes };
      }),

    startSecurityEmail: (token, email, deadline) =>
      call(async () => {
        const result = await api.me["security-email-registrations"].post({ email }, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    verifySecurityEmail: (token, code, deadline) =>
      call(async () => {
        const result = await api.me["security-email"].put({ code }, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    removeSecurityEmail: (token, deadline) =>
      call(async () => {
        const result = await api.me["security-email"].delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    sendConfirmCode: (token, deadline) =>
      call(async () => {
        const result = await api.me["confirmation-codes"].post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    checkCode: (token, answer, deadline) =>
      call(async () => {
        const result = await api.me.confirmations.post(answer, as(token, deadline));
        if (result.error) return mapped(result.error, CONFIRM);
        return { ok: true };
      }),

    chatTicket: (token, state, flags, deadline) =>
      call(async () => {
        const result = await api.me.chat.tickets.post({ state, ...flags }, as(token, deadline));
        if (result.error) return mapped(result.error, CHAT_TICKET);
        return { ok: true, ticket: result.data.ticket };
      }),

    // The count never fails a page: any refusal, a malformed answer or a backend that is down is "not known".
    chatCount: async (token, deadline) => {
      const result = await api.me.chat.count.get(as(token, deadline)).catch(() => null);
      const unread: unknown = result?.data?.unread;
      return Number.isSafeInteger(unread) && (unread as number) >= 0 ? (unread as number) : null;
    },

    // The reminder never fails a page either: any refusal, an unknown state or a backend that is down is "not known".
    chatSetup: async (token, deadline) => {
      const result = await api.me.chat.setup.get(as(token, deadline)).catch(() => null);
      const state: unknown = result?.data?.state;
      return CHAT_SETUP.find((known) => known === state) ?? null;
    },

    devices: (token, deadline) =>
      call(async () => {
        const result = await api.me.sessions.get(as(token, deadline));
        if (result.error) return mapped(result.error, DEVICE);
        return {
          ok: true,
          devices: result.data.data.map((d): Device => ({ ...d })),
        };
      }),

    endDevice: (token, id, deadline) =>
      call(async () => {
        const result = await api.me.sessions({ id }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, DEVICE);
        return { ok: true };
      }),

    chatPasskeys: (token, deadline) =>
      call(async () => {
        const result = await api.me.chat.passkeys.get(as(token, deadline));
        if (result.error) return mapped(result.error, CHAT_PASSKEY);
        return { ok: true, passkeys: result.data.data };
      }),

    removeChatPasskey: (token, id, deadline) =>
      call(async () => {
        const result = await api.me.chat.passkeys({ id }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CHAT_PASSKEY);
        return { ok: true };
      }),

    deleteChatHistory: (token, deadline) =>
      call(async () => {
        const result = await api.me.chat.history.delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, CHAT_HISTORY);
        return { ok: true };
      }),

    deleteAccount: (token, deadline, records) =>
      call(async () => {
        const result = await api.me.account.delete(undefined, {
          ...as(token, deadline),
          query: records ? { records: "delete" } : {},
        });
        if (result.error) return mapped(result.error, ACCOUNT_DELETE);
        return { ok: true };
      }),

    notifications: (token, deadline, limit) =>
      call(async () => {
        const result = await api.me.notifications.get({
          query: { limit },
          ...as(token, deadline),
        });
        if (result.error) return mapped(result.error, NOTIFICATIONS);
        const entries = result.data.data.map((entry) => ({
          id: entry.id,
          reason: entry.reason,
          topic: entry.topic,
          sentAt: entry.sentAt,
          seen: entry.seen,
        }));
        return {
          ok: true,
          list: {
            entries,
            count: result.data.count,
            more: result.data.cursor !== undefined,
          } satisfies NotificationPage,
        };
      }),

    markNotificationsSeen: (token, deadline, upTo) =>
      call(async () => {
        const result = await api.me.notifications.seen.post({ upTo }, as(token, deadline));
        if (result.error) return mapped(result.error, NOTIFICATIONS);
        return { ok: true };
      }),

    dismissNotifications: (token, deadline, ids) =>
      call(async () => {
        const result = await api.me.notifications.dismissals.post({ ids: [...ids] }, as(token, deadline));
        if (result.error) return mapped(result.error, NOTIFICATIONS);
        return { ok: true };
      }),

    dismissNotificationsUpTo: (token, deadline, upTo) =>
      call(async () => {
        const result = await api.me.notifications.dismissals.post({ upTo }, as(token, deadline));
        if (result.error) return mapped(result.error, NOTIFICATIONS);
        return { ok: true };
      }),

    searchWeb: (token, deadline, query, page = 1, category = "web", filters = {}) =>
      call(async () => {
        const { engines, ...options } = filters;
        const result = await api.search.web.get({
          query: {
            q: query,
            page,
            category,
            ...options,
            ...(engines === undefined ? {} : { engines: engines.join(",") }),
          },
          ...as(token, deadline),
        });
        if (result.error) return mapped(result.error, SEARCH);
        return {
          ok: true,
          results: result.data.data,
          partial: result.data.partial,
        };
      }),

    searchCapabilities: (token, deadline) =>
      call(async () => {
        const result = await api.search.capabilities.get(as(token, deadline));
        if (result.error) return mapped(result.error, SEARCH);
        return { ok: true, ...result.data };
      }),

    searchMedia: (token, deadline, path) =>
      call(async () => {
        const result = await api.search.media.get({ query: { path }, ...as(token, deadline) });
        if (result.error) return mapped(result.error, SEARCH);
        const contentType = new Headers(result.headers).get("x-image-content-type");
        if (
          !(result.data instanceof ArrayBuffer) ||
          contentType === null ||
          !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(contentType)
        )
          throw new AppError("service.unavailable");
        return { ok: true, bytes: result.data, contentType };
      }),

    searchPeople: (token, deadline, query) =>
      call(async () => {
        const result = await api.search.people.get({
          query: query === null ? {} : { q: query },
          ...as(token, deadline),
        });
        if (result.error) return mapped(result.error, PEOPLE);
        return { ok: true, results: result.data.data };
      }),
  };
}
