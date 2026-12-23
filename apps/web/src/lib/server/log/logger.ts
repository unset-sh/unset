// This app's log events, on the shared structured logger (@unset-sh/server-kit).
import { defineLogger, type LogFields as Fields } from "@unset-sh/server-kit";
import { AppError, type ErrorCode } from "../../errors/index.ts";

/** This app's events; the shared logger adds its own and logs anything else as `log.unknown_event`. */
const EVENTS = [
  // The HTTP server kit: one line per response, a fired deadline, a handler result that came too late, a
  // failed listen, and the shutdown drain.
  "http.request",
  "http.deadline",
  "http.late_result",
  "http.listen_failed",
  "http.drain",
  "tls.cert_expiring",
  // The trusted proxy: a header-mode request that did not come from the edge (logged without its address).
  "proxy.untrusted_peer",
  // The rate limiter: a limiter error, which denies.
  "ratelimit.error",
  // The shared rate-limit store did not answer, so the process limited from its own memory (at most once a minute).
  "ratelimit.shared_unavailable",
  // The CSRF gate: a request other than GET or HEAD it denied, with a fixed reason word.
  "csrf.denied",
  // Starting a sign-in: a failure that is none of the expected ones (the error class as kind, never its message).
  "oauth.authorize_failed",
  // Completing it: the sign-in's outcome as service-wide counts with no DID.
  "auth.login_succeeded",
  "auth.login_denied",
  // Signing out of this browser: a count with no DID.
  "auth.logout_this_browser",
  // A member deleted their unset.sh account: a count with no DID.
  "auth.account_deleted",
  // A sign-in replaced this browser's earlier session, and ending that one failed: it stays until it expires. No field.
  "auth.replaced_session_kept",
  // A browser reported an error no page handled (routes/client-errors): its route id, class and status only.
  "client.error",
] as const;

export const createLogger = defineLogger(EVENTS, (error): ErrorCode =>
  error instanceof AppError ? error.code : "internal.error",
);
export type Logger = ReturnType<typeof createLogger>;
type LogFields = Fields<ErrorCode>;

/** The status in the log line of a request whose caller left before its answer; no one receives it. */
export const CALLER_GONE = 499;

const METHODS: readonly NonNullable<LogFields["method"]>[] = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
];

/** A request's method as the log field, left out when it is none the field allows. */
export const methodField = (method = ""): Pick<LogFields, "method"> => {
  const known = METHODS.find((m) => m === method);
  return known === undefined ? {} : { method: known };
};
