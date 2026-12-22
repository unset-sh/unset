// How a store call fails apart from a database error of its own: the caller's deadline fired, or the store cannot answer
// (the key ring lacks the key a stored value was sealed with, or for the OAuth stores any database or driver error). The code is the error's whole message; logs carry it, no response does.

export type StoreErrorCode = "store.deadline" | "store.unavailable";

export class StoreError extends Error {
  readonly code: StoreErrorCode;

  constructor(code: StoreErrorCode, options: { cause?: unknown } = {}) {
    super(code, options);
    this.name = "StoreError";
    this.code = code;
  }
}
