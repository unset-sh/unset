// The style routes' request and response schemas (packages/lexicons/lexicons/sh/unset/actor/style.json).
import { t } from "elysia";
import { Problem } from "../../server/http/problem.ts";
import { closed, styleFields } from "../../server/http/schema.ts";

/** The fields an edit changes, at least one. */
export const StyleEditBody = closed(
  { accent: t.Optional(styleFields.accent), typography: t.Optional(styleFields.typography) },
  { minProperties: 1 },
);
export const StyleRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
export const StyleFailed = Problem(502, ["failed"]);
export const StyleConflict = Problem(409, ["conflict"]);
