// The report route's request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";
import { REASONS } from "./contracts.ts";

export const ReportBody = closed({
  subject: t.String({ minLength: 8, maxLength: 2048, pattern: "^did:[a-z]+:[A-Za-z0-9._:%-]+$" }),
  reason: t.UnionEnum(REASONS),
  /** What happened, in the member's words; com.atproto.moderation.createReport takes at most 2000 graphemes. */
  details: t.Optional(t.String({ maxLength: 2000 })),
});
export const ReportedBody = closed({ reported: t.Literal(true) });

export const ReportRefused = {
  400: Problem(400, ["invalid_request", "self"]),
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable", "reports_unavailable"]),
} as const;
