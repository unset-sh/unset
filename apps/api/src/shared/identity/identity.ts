// What the rest of the app hears about an identity. libs/atproto/identity.ts resolves it, the one place that does.
import type { Did, Handle } from "./syntax.ts";

/**
 * A signed-in member with the Better Auth user they are: someone who deletes their account and signs up again has
 * another, so a write of the old one can be told from theirs. The user id never leaves the API.
 */
export type AccountUser = { readonly did: Did; readonly userId: string };

/**
 * Why an account has no answer. Only `unavailable` means it could not be asked; the others are answers.
 * `not_found`: no such handle, or a DID that is unknown or tombstoned. `invalid_doc`: its DID document, or the PDS
 * address in it, is not one we may use. `unverified`: the handle names an account whose DID document does not name it.
 */
export type IdentityErrorKind = "not_found" | "invalid_doc" | "unverified" | "unavailable";

/** An identity that has no answer. The message is the kind only: a DID or handle is personal data (SE-7). */
export class IdentityError extends Error {
  readonly kind: IdentityErrorKind;
  constructor(kind: IdentityErrorKind) {
    super(kind);
    this.name = "IdentityError";
    this.kind = kind;
  }
}

/** The IdentityError in `error` or its causes: the atproto libraries wrap what their resolver throws. */
export function identityErrorIn(error: unknown): IdentityError | undefined {
  let current = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if (current instanceof IdentityError) return current;
    current = current.cause;
  }
  return undefined;
}

/**
 * Whether an account may be shown under a handle: the handle resolves to the DID, and the DID document names the
 * handle. `invalid` says it does not; `unavailable` says nobody could tell, and is never a reason to take a name away.
 * `last_known` is `unavailable` with the handle it last verified under, at most an hour ago: words on a page may use
 * it, and nothing else may. No link, permission, attribution or match rests on it.
 */
export type HandleVerdict =
  | { readonly status: "verified"; readonly handle: Handle }
  | { readonly status: "last_known"; readonly handle: Handle }
  | { readonly status: "invalid" }
  | { readonly status: "unavailable" };

/**
 * What an answer says an account is called. `handle` verifies, so it may be linked, matched and stored; `lastHandle` is
 * `last_known`'s, words to show beside a link by DID; neither when there is no name to give.
 */
export type HandleNames = { readonly handle?: string; readonly lastHandle?: string };

export function namesOf(verdict: HandleVerdict): HandleNames {
  if (verdict.status === "verified") return { handle: verdict.handle };
  return verdict.status === "last_known" ? { lastHandle: verdict.handle } : {};
}

/** `namesOf`, saying `handle.invalid` (atproto.com/specs/handle) for a handle that does not verify. */
export const publicNamesOf = (verdict: HandleVerdict): HandleNames =>
  verdict.status === "invalid" ? { handle: "handle.invalid" } : namesOf(verdict);
