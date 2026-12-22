// Classifying a PDS failure. Pure: no I/O. The mappings are the error classes of the OAuth client and our own lock and
// egress errors. A message is never logged: TokenRefreshError's text contains the DID.

import {
  AuthMethodUnsatisfiableError,
  OAuthResponseError,
  TokenInvalidError,
  TokenRefreshError,
  TokenRevokedError,
} from "@atproto/oauth-client";
import { isXrpcErrorPayload, XrpcFetchError, XrpcResponseError } from "@atproto/lex-client";
import { identityErrorIn } from "../../../domains/identity/index.ts";
import { isUnreachable, NetGuardError } from "../../egress/index.ts";

export function className(error: unknown): string {
  return error instanceof Error && error.name !== "" ? error.name : "Error";
}

function record(error: unknown): Record<string, unknown> | undefined {
  return typeof error === "object" && error !== null ? (error as Record<string, unknown>) : undefined;
}

export function statusOf(error: unknown): number | undefined {
  const status = record(error)?.status;
  return typeof status === "number" ? status : undefined;
}

function errorCode(error: unknown): string | undefined {
  const code = record(error)?.error;
  return typeof code === "string" ? code : undefined;
}

/** `WWW-Authenticate` from a Headers object or a plain map (the two shapes a caller passes). */
function authenticate(error: unknown): string | undefined {
  const headers = record(error)?.headers;
  if (headers instanceof Headers) return headers.get("www-authenticate") ?? undefined;
  if (typeof headers !== "object" || headers === null) return undefined;
  const map = headers as Record<string, unknown>;
  const value = map["www-authenticate"] ?? map["WWW-Authenticate"];
  return typeof value === "string" ? value : undefined;
}

/** RFC 9449 nonce handshake, not a dead credential; the library retries one itself. */
export function isDpopNonceHandshake(error: unknown): boolean {
  if (errorCode(error) === "use_dpop_nonce") return true;
  return authenticate(error)?.includes('error="use_dpop_nonce"') === true;
}

export function isLockTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "LockTimeout") return true;
  // src/libs/postgres/lock.ts throws LockError with code lock.timeout; matched by name, not imported.
  return error.name === "LockError" && record(error)?.code === "lock.timeout";
}

/** What `client.restore` did. `unexpected` is still not a logout: the caller logs the class and returns transient. */
export function restoreOutcome(error: unknown): "auth_dead" | "lock_timeout" | "unavailable" | "unexpected" {
  if (
    error instanceof TokenRefreshError ||
    error instanceof TokenRevokedError ||
    // Also a member who moved their PDS, and a stored set the library cannot read.
    error instanceof TokenInvalidError ||
    // Our client key the set is bound to is no longer in the keyset.
    error instanceof AuthMethodUnsatisfiableError ||
    errorCode(error) === "invalid_grant"
  ) {
    return "auth_dead";
  }
  if (isLockTimeout(error)) return "lock_timeout";
  // A renewal asks for the member's identity afresh first, so an outage there comes before any token is spent.
  if (isUnreachable(error) || identityErrorIn(error)?.kind === "unavailable") return "unavailable";
  if (error instanceof OAuthResponseError && error.status >= 500) return "unavailable";
  return "unexpected";
}

export type OpFailure =
  | { readonly kind: "handshake" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "scope_missing"; readonly scope?: string }
  | { readonly kind: "rejected"; readonly xrpcError: string; readonly status: number }
  | { readonly kind: "retryable" }
  /** The official client got no answer. Not sent again: a write may have landed, and nothing here tells which it was. */
  | { readonly kind: "unanswered" }
  | { readonly kind: "unexpected" };

/** The refusal a PDS named. Without one, a 4xx may come from a proxy on the way, which says nothing about the call. */
function xrpcName(error: unknown): string | undefined {
  if (error instanceof XrpcResponseError) return isXrpcErrorPayload(error.payload) ? error.error : undefined;
  if (!(error instanceof Error) || error.name === "" || error.name === "Error") return undefined;
  return error.name;
}

/**
 * A 403 for a grant that does not cover the call. A PDS sends ScopeMissingError as `{error: "ScopeMissingError",
 * message}`; the client's XRPCError carries that word as `error` and keeps `name` "Error". The class itself (`name`)
 * is matched too, and the `insufficient_scope` challenge of RFC 6750.
 */
function scopeMissing(error: unknown): boolean {
  if (errorCode(error) === "ScopeMissingError") return true;
  if (error instanceof Error && error.name === "ScopeMissingError") return true;
  return authenticate(error)?.includes('error="insufficient_scope"') === true;
}

/** ScopeMissingError's message is `Missing required scope "<scope>"`; a `scope` field wins. */
function missingScope(error: unknown): string | undefined {
  const scope = record(error)?.scope;
  if (typeof scope === "string") return scope;
  const message = error instanceof Error ? error.message : undefined;
  return message === undefined ? undefined : /^Missing required scope "([^"\s]{1,256})"$/.exec(message)?.[1];
}

/** How one XRPC attempt failed. A handshake is not a 401 logout. */
export function opFailure(error: unknown): OpFailure {
  if (isDpopNonceHandshake(error)) return { kind: "handshake" };
  const status = statusOf(error);
  if (status === 401) return { kind: "unauthorized" };
  if (status === 429) return { kind: "rate_limited" };
  // A body the PDS will not take. uploadBlob defines no error of its own, so the client throws a plain XRPCError
  // (`error` from the body, else "PayloadTooLarge" from the code), which the rule below would read as unexpected. A
  // proxy's bare 413 reads the same.
  if (status === 413) return { kind: "rejected", xrpcError: errorCode(error) ?? "PayloadTooLarge", status };
  if (status === 403 && scopeMissing(error)) {
    const scope = missingScope(error);
    return scope === undefined ? { kind: "scope_missing" } : { kind: "scope_missing", scope };
  }
  if (status !== undefined && status >= 400 && status < 500) {
    const name = xrpcName(error);
    if (name !== undefined) return { kind: "rejected", xrpcError: name, status };
  }
  // Not a wrapped one, which the member's OAuth session throws: writes that lost their answer would be sent again.
  if (error instanceof NetGuardError && isUnreachable(error)) return { kind: "retryable" };
  if (status !== undefined && status >= 500) return { kind: "retryable" };
  if (error instanceof XrpcFetchError) return { kind: "unanswered" };
  return { kind: "unexpected" };
}
