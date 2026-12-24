// Starting and completing a sign-in at the account's authorization server. The library's `authorize` resolves the
// handle, stores its state with our appState in the sealed state store, pushes the request (PAR) and returns the URL
// the browser goes to; its errors become the few outcomes the sign-in page tells apart. The library's `callback`
// spends its stored state (single use), checks `iss` against that state's issuer, exchanges the code, and checks that
// the grant holds `atproto` and that the token's `sub` is a DID whose PDS this issuer serves.
import { OAuthCallbackError, OAuthResponseError } from "@atproto/oauth-client";
import { type Did, type IdentityError, identityErrorIn, parseDid } from "../../../shared/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { isUnreachable, NetGuardError } from "../../egress/index.ts";
import type { createOAuthClient, NewGrant } from "./oauth-client.ts";
import { withRevokeTimeout } from "./revoke-timeout.ts";
import { SCOPE } from "./scopes.ts";

type Client = Awaited<ReturnType<typeof createOAuthClient>>["client"];

export type AuthorizeFailure =
  "handle_unverified" | "handle_not_found" | "identity_unavailable" | "pds_unreachable" | "failed";
export type AuthorizeResult =
  { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: AuthorizeFailure };
export type AuthorizeOptions = {
  /** Handed back at the callback; the server never sees it (the library sends its own random `state`). */
  readonly appState: string;
  /** "none" asks the server for no page at all, and it answers with an error when it would need one. */
  readonly prompt?: "login" | "create" | "consent" | "none";
  /** The request's deadline; the 10 s limit nests inside it (RE-1). */
  readonly deadline: AbortSignal | null;
  readonly log: Logger;
};

const AUTHORIZE_TIMEOUT_MS = 10_000;
const END_REFUSED_MS = 5_000;

/** `input` is a handle, or the sign-up server's URL for a new account; the library also takes a DID. */
export async function authorize(
  client: Pick<Client, "authorize">,
  input: string,
  options: AuthorizeOptions,
): Promise<AuthorizeResult> {
  const timeout = AbortSignal.timeout(AUTHORIZE_TIMEOUT_MS);
  const signal = options.deadline ? AbortSignal.any([options.deadline, timeout]) : timeout;
  try {
    const url = await client.authorize(input, {
      state: options.appState,
      scope: SCOPE,
      signal,
      ...(options.prompt ? { prompt: options.prompt } : {}),
    });
    return pushed(url, options.log);
  } catch (error) {
    return failure(error, options.log);
  }
}

/** A server that offered no PAR endpoint; the library then puts the whole request in the browser's URL. */
class ParMissingError extends Error {
  constructor() {
    super("authorization server offers no PAR endpoint");
    this.name = "ParMissingError";
  }
}

/**
 * Every client must use PAR. The library falls back to a URL with the request in its query when the server offers no
 * PAR endpoint, so only a URL carrying a `request_uri` and no PKCE challenge is sent to the browser: the fallback
 * always adds `code_challenge`.
 */
function pushed(url: URL, log: Logger): AuthorizeResult {
  const isPushed = url.searchParams.has("request_uri") && !url.searchParams.has("code_challenge");
  return isPushed ? { ok: true, url } : failure(new ParMissingError(), log);
}

function failure(error: unknown, log: Logger): AuthorizeResult {
  const reason = reasonOf(error);
  if (reason === "failed") log.warn("oauth.authorize_failed", { kind: kindOf(error) });
  return { ok: false, reason };
}

function reasonOf(error: unknown): AuthorizeFailure {
  const identity = identityErrorIn(error);
  if (identity !== undefined) return identityReason(identity);
  return unreachable(error) ? "pds_unreachable" : "failed";
}

/** What the sign-in page is told of an identity that does not resolve. */
export function identityReason({ kind }: IdentityError): AuthorizeFailure {
  if (kind === "unavailable") return "identity_unavailable";
  return kind === "unverified" ? "handle_unverified" : "handle_not_found";
}

/** The server could not be reached or failed itself, as opposed to refusing; a host with no address is one of them. */
const unreachable = (error: unknown): boolean =>
  isUnreachable(error) ||
  causes(error).some(
    (cause) =>
      (cause instanceof NetGuardError && cause.code === "egress.dns_no_record") ||
      (cause instanceof DOMException && (cause.name === "TimeoutError" || cause.name === "AbortError")) ||
      (cause instanceof OAuthResponseError && cause.status >= 500),
  );

export type CallbackFailure = "consent_denied" | "expired" | "pds_unreachable" | "failed";
export type CompletedSignIn = {
  readonly ok: true;
  readonly did: Did;
  /** Not stored yet: the caller accepts it, or ends it. */
  readonly grant: NewGrant;
};
/**
 * The server could not answer a prompt=none request without a page. It names a reason (login_required,
 * consent_required, interaction_required, account_selection_required) and gives the state back, so the route can ask
 * once more, with a page.
 */
export type SilentRefusal = { readonly ok: false; readonly reason: "interaction_required"; readonly appState: string };
/** A cancellation carries only our stored state, so the starting browser can retain its return path. */
export type ConsentDenied = { readonly ok: false; readonly reason: "consent_denied"; readonly appState: string };
export type CallbackResult =
  | CompletedSignIn
  | SilentRefusal
  | ConsentDenied
  | { readonly ok: false; readonly reason: Exclude<CallbackFailure, "consent_denied"> };

/** The OIDC prompt=none errors. */
const NEEDS_A_PAGE: ReadonlySet<string> = new Set([
  "login_required",
  "consent_required",
  "interaction_required",
  "account_selection_required",
]);

/** `query` is the callback URL's whole query, passed to the library as it came. */
export async function completeAuthorization(
  exchange: (query: URLSearchParams) => Promise<NewGrant>,
  query: URLSearchParams,
  log: Logger,
): Promise<CallbackResult> {
  let grant: NewGrant;
  try {
    grant = await exchange(query);
  } catch (error) {
    // The library's callback spends stored state, then attaches its appState to error responses, access_denied
    // included; the callback query never supplies this value.
    if (error instanceof OAuthCallbackError && error.state !== undefined) {
      if (error.params.get("error") === "access_denied") {
        return { ok: false, reason: "consent_denied", appState: error.state };
      }
      if (NEEDS_A_PAGE.has(error.params.get("error") ?? "")) {
        return { ok: false, reason: "interaction_required", appState: error.state };
      }
    }
    const reason = callbackReason(error);
    if (reason === "failed") log.warn("oauth.callback_failed", { kind: kindOf(error) });
    return { ok: false, reason };
  }
  const did = parseDid(grant.did);
  if (did === null) {
    log.warn("oauth.callback_failed", { kind: "bad_sub" });
    await endNewGrant(grant, log);
    return { ok: false, reason: "failed" };
  }
  return { ok: true, did, grant };
}

/** Ends a grant that was refused. A failure is logged only: the server ends an unused grant by itself in time. */
export const endNewGrant = (grant: NewGrant, log: Logger): Promise<void> =>
  withRevokeTimeout(grant.end(), AbortSignal.timeout(END_REFUSED_MS)).catch((error: unknown) =>
    log.warn("oauth.revoke_failed", { kind: kindOf(error) }),
  );

function callbackReason(error: unknown): Exclude<CallbackFailure, "consent_denied"> {
  if (error instanceof OAuthCallbackError) {
    // No stored state for this `state` (unknown, expired or spent): the library throws before it has an appState to
    // attach; every later failure carries ours.
    if (error.state === undefined) return "expired";
  }
  // The check of the token's `sub` asks for the identity afresh: one that could not be asked refused nobody.
  if (identityErrorIn(error)?.kind === "unavailable") return "pds_unreachable";
  return unreachable(error) ? "pds_unreachable" : "failed";
}

/** The error and its causes, outermost first; a short bounded walk, since a cause chain is the library's to build. */
function causes(error: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let current = error; current !== undefined && chain.length < 8; current = current.cause) {
    chain.push(current);
    if (!(current instanceof Error)) break;
  }
  return chain;
}

/** The error's class name for the log, never its message (which can name a handle, DID or host). */
const kindOf = (error: unknown): string => (error instanceof Error ? error.constructor.name : "unknown");
