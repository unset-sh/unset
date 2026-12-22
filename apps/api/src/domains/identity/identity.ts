// What the rest of the app hears about an identity. libs/atproto/identity.ts resolves it, the one place that does.
import type { Handle } from "./syntax.ts";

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
 */
export type HandleVerdict =
  | { readonly status: "verified"; readonly handle: Handle }
  | { readonly status: "invalid" }
  | { readonly status: "unavailable" };

/**
 * The handle in a public answer: `handle.invalid` (atproto.com/specs/handle) for one that does not verify, and none at
 * all when it could not be checked.
 */
export function shownHandle(verdict: HandleVerdict): string | undefined {
  if (verdict.status === "unavailable") return undefined;
  return verdict.status === "verified" ? verdict.handle : "handle.invalid";
}
