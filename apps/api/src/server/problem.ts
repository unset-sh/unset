// The one error shape every route answers: an RFC 9457 `application/problem+json` document with `type` about:blank,
// the status's standard phrase as `title`, and a `code` web branches on. It carries no `detail` or message text.
import { PROBLEM_TITLES as TITLES, problem, type ProblemBody, type ProblemStatus } from "@unset-sh/server-kit";
import { t } from "elysia";

export { PROBLEM_CONTENT_TYPE, problem, type ProblemBody, type ProblemStatus } from "@unset-sh/server-kit";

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
