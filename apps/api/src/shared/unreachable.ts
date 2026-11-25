// The end of an exhaustive branch: `value` is `never` when every case is handled, so a new case fails the type check
// where it is not handled. Reached at run time only if a value escaped its type; then it throws, and the route's
// error hook answers 500 instead of ending with no response.
export function unreachable(value: never): never {
  throw new TypeError(`unhandled case: ${String(value)}`);
}
