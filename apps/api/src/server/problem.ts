// The one error shape every route answers (docs/api-conventions.md "Errors"): an RFC 9457 problem document,
// `application/problem+json` (https://www.rfc-editor.org/rfc/rfc9457, read 2026-11-24). `type` is `about:blank`, so
// `title` is the status's standard phrase (§4.2.1); `code` is the extension member web branches on (§3.2). There is
// no `detail`: a problem never carries message text, input, an identifier or anything from inside backend.
import { t } from "elysia";

export const PROBLEM_CONTENT_TYPE = "application/problem+json";

/** The statuses backend refuses with, and their phrases (RFC 9110 §15). */
const TITLES = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  413: "Content Too Large",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
} as const;

export type ProblemStatus = keyof typeof TITLES;
type Title<S extends ProblemStatus> = (typeof TITLES)[S];

/** Distributes over a union of statuses, so each status keeps its own title. */
export type ProblemBody<S extends ProblemStatus, C extends string> = S extends ProblemStatus
  ? { readonly type: "about:blank"; readonly title: Title<S>; readonly status: S; readonly code: C }
  : never;

/** The problem document for `status` and `code`. */
export const problem = <const S extends ProblemStatus, const C extends string>(status: S, code: C): ProblemBody<S, C> =>
  ({ type: "about:blank", title: TITLES[status], status, code }) as ProblemBody<S, C>;

/** The schema of the problem a route answers with `status`, naming every `code` it can carry. */
export const Problem = <const S extends ProblemStatus, const C extends readonly [string, ...string[]]>(
  status: S,
  codes: C,
) =>
  t.Object(
    {
      type: t.Literal("about:blank"),
      title: t.Literal(TITLES[status]),
      status: t.Literal(status),
      code: t.UnionEnum(codes),
    },
    { additionalProperties: false },
  );

/**
 * A refusal of one field of the body: the problem with a `field` extension member (RFC 9457 §3.2) naming it, so the
 * caller can show the message beside that field. It names the field, never what was in it.
 */
export const fieldProblem = <const S extends ProblemStatus, const C extends string, const F extends string>(
  status: S,
  code: C,
  field: F,
): ProblemBody<S, C> & { readonly field: F } => ({ ...problem(status, code), field });

/** The schema of a field refusal: the codes it can carry and the fields it can name. */
export const FieldProblem = <
  const S extends ProblemStatus,
  const C extends readonly [string, ...string[]],
  const F extends readonly [string, ...string[]],
>(
  status: S,
  codes: C,
  fields: F,
) =>
  t.Object(
    {
      type: t.Literal("about:blank"),
      title: t.Literal(TITLES[status]),
      status: t.Literal(status),
      code: t.UnionEnum(codes),
      field: t.UnionEnum(fields),
    },
    { additionalProperties: false },
  );

/**
 * Every route shares these refusals (internal-api.ts `onError`). Elysia validates params as well as bodies (`422`).
 * A body that does not parse is `400` where the route parses one. An error no handler caught is `500`.
 */
export const ALWAYS = {
  400: Problem(400, ["invalid_request"]),
  422: Problem(422, ["invalid_request"]),
  500: Problem(500, ["failed"]),
};
/** The origin gate's refusal (internal-api.ts), which any route can answer. */
export const UNTRUSTED_ORIGIN = Problem(403, ["untrusted_origin"]);
