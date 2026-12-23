// Identity: who an account is, in the app's own words. The lookups are libs/atproto/identity.ts.
export { askedBy, type Asker, askerOf, withAsker, workingFor } from "./asker.ts";
export {
  type AccountUser,
  type HandleNames,
  type HandleVerdict,
  IdentityError,
  type IdentityErrorKind,
  identityErrorIn,
  namesOf,
  publicNamesOf,
} from "./identity.ts";
export { isReservedName, RESERVED_NAMES } from "./reserved-names.ts";
export { type Did, type Handle, MAX_ACCOUNT_NAME, parseDid, parseHandle } from "./syntax.ts";
