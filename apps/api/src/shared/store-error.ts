// How a store call fails apart from a database error of its own: the caller's deadline fired, or the store cannot answer
// (the key ring lacks the key a stored value was sealed with, or for the OAuth stores any database or driver error), or
// a write meant for one stored version found another or none, or an earlier release stored the value in a form no longer
// read. The code is the error's whole message; logs carry it, no
// response does.

export type StoreErrorCode = "store.deadline" | "store.unavailable" | "store.superseded" | "store.old_format";

export class StoreError extends Error {
  readonly code: StoreErrorCode;

  constructor(code: StoreErrorCode, options: { cause?: unknown } = {}) {
    super(code, options);
    this.name = "StoreError";
    this.code = code;
  }
}
