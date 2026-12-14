// The one refusal shape every service answers: an RFC 9457 `application/problem+json` document with `type`
// about:blank, the status's standard phrase as `title`, and a fixed `code` callers branch on. No detail or message.
export const PROBLEM_CONTENT_TYPE = "application/problem+json";

/** The statuses services refuse with, and their phrases (RFC 9110 §15). */
export const PROBLEM_TITLES = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  411: "Length Required",
  413: "Content Too Large",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
} as const;

export type ProblemStatus = keyof typeof PROBLEM_TITLES;

/** Distributes over a union of statuses, so each status keeps its own title. */
export type ProblemBody<S extends ProblemStatus, C extends string> = S extends ProblemStatus
  ? { readonly type: "about:blank"; readonly title: (typeof PROBLEM_TITLES)[S]; readonly status: S; readonly code: C }
  : never;

/** The problem document for `status` and `code`. */
export const problem = <const S extends ProblemStatus, const C extends string>(status: S, code: C): ProblemBody<S, C> =>
  ({ type: "about:blank", title: PROBLEM_TITLES[status], status, code }) as ProblemBody<S, C>;
