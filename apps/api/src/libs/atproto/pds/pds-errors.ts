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
import { identityErrorIn } from "../../../shared/identity/index.ts";
import { isUnreachable, NetGuardError } from "../../egress/index.ts";
import { isBusy } from "../../../shared/busy.ts";
import { StoreError } from "../../../shared/store-error.ts";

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

export function isLockTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "LockTimeout") return true;
  // The turn on a token set did not come in time (src/libs/postgres/work-lease.ts).
  return isBusy(error);
}

/** What `client.restore` did. `unexpected` is still not a logout: the caller logs the class and returns transient. */
export function restoreOutcome(
  error: unknown,
): "auth_dead" | "old_format" | "lock_timeout" | "unavailable" | "unexpected" {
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
  // Only a new sign-in replaces it. It is not dead: nothing is known of the grant, so nothing ends it.
  if (error instanceof StoreError && error.code === "store.old_format") return "old_format";
  if (isLockTimeout(error)) return "lock_timeout";
  // A renewal asks for the member's identity afresh first, so an outage there comes before any token is spent.
  if (isUnreachable(error) || identityErrorIn(error)?.kind === "unavailable") return "unavailable";
  if (error instanceof OAuthResponseError && error.status >= 500) return "unavailable";
  return "unexpected";
}

export type OpFailure =
  | { readonly kind: "unauthorized" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "scope_missing" }
  | { readonly kind: "rejected"; readonly xrpcError: string; readonly status: number }
  | { readonly kind: "retryable" }
  /** No answer, or one that leaves open whether a write landed (`writeFailure`). Not sent again. */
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

type Refusal = { readonly names: readonly string[]; readonly statuses: readonly number[] };

/**
 * Whether the official client's call was refused with one of `names`. A name counts only in an XRPC error body and under
 * the status it comes with: a server that is down or busy (5xx, 429) says nothing of the record, whatever it names.
 */
export function isRefusal(error: unknown, { names, statuses }: Refusal): boolean {
  if (!(error instanceof XrpcResponseError) || !statuses.includes(error.status)) return false;
  return isXrpcErrorPayload(error.payload) && names.includes(error.error);
}
/** The status the official client's call was refused with, and the name when the answer was an XRPC error. */
export const refusalOf = (error: unknown): { readonly status?: number; readonly name?: string } =>
  error instanceof XrpcResponseError
    ? { status: error.status, ...(isXrpcErrorPayload(error.payload) ? { name: error.error } : {}) }
    : {};

/** The lexicons give no status. @atproto/pds 0.6.0 answers 400; the other is what HTTP has for the same thing. */
export const notFound = (name: "RecordNotFound" | "BlobNotFound" | "RepoNotFound"): Refusal => ({
  names: [name],
  statuses: [400, 404],
});
export const INVALID_SWAP: Refusal = { names: ["InvalidSwap"], statuses: [400, 409] };

/**
 * What a PDS refuses a commit with before it writes, read in @atproto/pds 0.6.0 (dist/) and what it runs on. A 429 is
 * left out though that PDS sends one before it writes: a proxy or another PDS may count a commit it already carried out.
 */
const WROTE_NOTHING: readonly Refusal[] = [
  // api/com/atproto/repo/{applyWrites,putRecord}.js, repo/prepare.js, actor-store/{repo,blob}/transactor.js, whose
  // transaction a throw undoes; InvalidToken: auth-verifier.js.
  {
    names: ["InvalidRequest", "InvalidToken", "BlobNotFound", "InvalidMimeType", "InvalidSize"],
    statuses: [400],
  },
  // auth-verifier.js, and @atproto/oauth-provider 0.28.0 errors/*.js for the token and its proof.
  {
    names: [
      "AuthenticationRequired",
      "AuthMissing",
      "AccountTakedown",
      "AccountDeactivated",
      "invalid_token",
      "invalid_dpop_proof",
      "use_dpop_nonce",
    ],
    statuses: [401],
  },
  // auth-verifier.js.
  { names: ["AccountNotFound"], statuses: [403] },
  // @atproto/xrpc-server 0.13.20 util.js, and body-parser, which it reads a body with.
  { names: ["PayloadTooLarge", "PayloadTooLargeError"], statuses: [413] },
  { names: ["UnsupportedMediaType", "UnsupportedMediaTypeError"], statuses: [415] },
];

/** The PDS answered a write with what does not say whether it was carried out. */
class UncertainWriteError extends Error {
  override readonly name = "UncertainWriteError";
}

/**
 * A space of the member's has other rules than unset keeps it under (space-client.ts). Thrown before anything is written
 * there, and caught by the call it is in (pds-call.ts), which has it put right.
 */
export class SpaceRulesError extends Error {
  override readonly name = "SpaceRulesError";
  readonly spaceType: string;
  /** Whether others than unset lets in could read it, or who is on its list. */
  readonly open: boolean;
  /** Gives it unset's rules; whether it then says it has them. False when the grant does not cover that. */
  readonly correct: () => Promise<boolean>;
  constructor(found: Pick<SpaceRulesError, "spaceType" | "open" | "correct">) {
    super("The space has other rules than unset gave it");
    this.spaceType = found.spaceType;
    this.open = found.open;
    this.correct = found.correct;
  }
}

/** Whether the official client's call got one of the refusals after which nothing was written. */
export const wroteNothing = (error: unknown): boolean => WROTE_NOTHING.some((refusal) => isRefusal(error, refusal));

/** Why a write by the official client failed: `error` itself, unless it is an answer after which it may have landed. */
export function writeFailure(error: unknown): unknown {
  if (!(error instanceof XrpcResponseError)) return error;
  if (wroteNothing(error)) return error;
  // The grant does not cover the call (@atproto/oauth-scopes 0.6.0 scope-missing-error.js, RFC 6750 section 3.1).
  if (error.status === 403 && scopeMissing(error)) return error;
  return new UncertainWriteError("The answer does not say whether the write landed", { cause: error });
}

/** How one XRPC attempt failed. */
export function opFailure(error: unknown): OpFailure {
  if (error instanceof SpaceRulesError) return { kind: "rejected", xrpcError: error.name, status: 403 };
  const status = statusOf(error);
  if (status === 401) return { kind: "unauthorized" };
  if (status === 429) return { kind: "rate_limited" };
  // A body the PDS will not take. uploadBlob defines no error of its own, so the client throws a plain XRPCError
  // (`error` from the body, else "PayloadTooLarge" from the code), which the rule below would read as unexpected. A
  // proxy's bare 413 reads the same.
  if (status === 413) return { kind: "rejected", xrpcError: errorCode(error) ?? "PayloadTooLarge", status };
  if (status === 403 && scopeMissing(error)) return { kind: "scope_missing" };
  if (status !== undefined && status >= 400 && status < 500) {
    const name = xrpcName(error);
    if (name !== undefined) return { kind: "rejected", xrpcError: name, status };
  }
  // Not a wrapped one, which the member's OAuth session throws: writes that lost their answer would be sent again.
  if (error instanceof NetGuardError && isUnreachable(error)) return { kind: "retryable" };
  if (status !== undefined && status >= 500) return { kind: "retryable" };
  if (error instanceof XrpcFetchError || error instanceof UncertainWriteError) return { kind: "unanswered" };
  return { kind: "unexpected" };
}
