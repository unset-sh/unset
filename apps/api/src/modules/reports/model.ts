// The report route's request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/http/problem.ts";
import { closed } from "../../server/http/schema.ts";
import { REASONS } from "../../domains/moderation/report.ts";

/** A member's report: an account's DID or one record's at:// URI. */
export const ReportBody = closed({
  subject: t.String({ minLength: 8, maxLength: 2048, pattern: "^(did:[a-z]+:[A-Za-z0-9._:%-]+|at://\\S+)$" }),
  reason: t.UnionEnum(REASONS),
  /** What happened, in the member's words; com.atproto.moderation.createReport takes at most 2000 graphemes. */
  details: t.Optional(t.String({ maxLength: 2000 })),
});
/** A signed-out visitor's report: an account's DID or one record's at:// URI, and how to reach them if they want. */
export const VisitorReportBody = closed({
  subject: t.String({ minLength: 8, maxLength: 2048, pattern: "^(did:[a-z]+:[A-Za-z0-9._:%-]+|at://\\S+)$" }),
  reason: t.UnionEnum(REASONS),
  details: t.Optional(t.String({ maxLength: 1500 })),
  contact: t.Optional(t.String({ maxLength: 254, format: "email" })),
});
export const ReportedBody = closed({ reported: t.Literal(true) });

export const ReportRefused = {
  400: Problem(400, ["invalid_request", "self"]),
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable", "reports_unavailable"]),
} as const;

export const VisitorReportRefused = {
  400: Problem(400, ["invalid_request"]),
  403: Problem(403, ["untrusted_origin"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["reports_unavailable"]),
} as const;
