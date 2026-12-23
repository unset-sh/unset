// Error codes for every failure: one catalog, an error class whose message is its code, and the only way a
// code goes into or comes out of a URL.
export { AppError, isUnanswered } from "./app-error.ts";
export { ERROR_CODES, type ErrorCode, isErrorCode } from "./catalog.ts";
export { ERROR_MESSAGES, messageForString, messageOf } from "./messages.ts";
export { readErrorParam, withErrorParam } from "./redirect.ts";
