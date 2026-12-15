// Identity: who an account is. It resolves DIDs and handles and verifies the handle, with the network supplied through
// the IdentityNetwork contract (implemented in src/adapters/atproto on the egress guard).
export type { FetchRequest, FetchTarget, HttpOutcome, IdentityNetwork, TxtOutcome } from "./contract.ts";
export type { ResolvedDid } from "./did-doc.ts";
export {
  type Consistency,
  createDidResolver,
  type DidResolverOptions,
  IdentityError,
  type IdentityErrorKind,
} from "./resolve-did.ts";
export { type HandleResolution, resolveHandle } from "./resolve-handle.ts";
export { isReservedName, RESERVED_NAMES } from "./reserved-names.ts";
export { type Did, type Handle, isHandleSyntax, MAX_ACCOUNT_NAME, parseDid, parseHandle } from "./syntax.ts";
export {
  createHandleVerifier,
  displayHandle,
  type HandleVerdict,
  type HandleVerifierOptions,
} from "./verify-handle.ts";
