// Structured logging for every process. Only allowlisted fields reach the line, and every string
// value is truncated, stripped of control characters and scrubbed.
export { CALLER_GONE, createLogger, type Logger, methodField } from "./logger.ts";
export { type LoggerOptions, scrub } from "@unset-sh/server-kit";
