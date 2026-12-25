// The one error shape every route answers: an RFC 9457 `application/problem+json` document with `type` about:blank,
// the status's standard phrase as `title`, and a `code` web branches on. It carries no `detail` or message text.
import { type ElysiaStatus, t } from "elysia";
import { unreachable } from "../../utils/unreachable.ts";
import type { StoreFailure } from "../store-failure.ts";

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
 * Every route shares these refusals (app.ts `onError`). Elysia validates params as well as bodies (`422`).
 * A body that does not parse is `400` where the route parses one. An error no handler caught is `500`, except that any
 * route answers `503` `failed` while the database cannot say whose session or grant it is.
 */
export const ALWAYS = {
  400: Problem(400, ["invalid_request"]),
  422: Problem(422, ["invalid_request"]),
  500: Problem(500, ["failed"]),
};
/** The origin gate's refusal (app.ts), which any route can answer. */
export const UNTRUSTED_ORIGIN = Problem(403, ["untrusted_origin"]);

type Answer<S extends ProblemStatus, C extends StoreFailure> = (
  code: S,
  body: ProblemBody<S, C>,
) => ElysiaStatus<S, ProblemBody<S, C>>;

/** `status` of a route that declares all four answers; with that of any other, the call does not compile. */
type DeclaresAll = Answer<401, "session_ended"> &
  Answer<403, "scope_missing"> &
  Answer<502, "failed"> &
  Answer<503, "pds_unreachable">;

/** The answer when the caller's own repo or space could not be read or written, by the one status each failure has. */
export function refuseStore(status: DeclaresAll, failure: StoreFailure) {
  switch (failure) {
    case "session_ended":
      return status(401, problem(401, failure));
    case "scope_missing":
      return status(403, problem(403, failure));
    case "failed":
      return status(502, problem(502, failure));
    case "pds_unreachable":
      return status(503, problem(503, failure));
    default:
      return unreachable(failure);
  }
}
