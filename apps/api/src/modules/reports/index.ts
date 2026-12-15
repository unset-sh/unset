// Reporting to unset's moderators (Ozone). A member reports an account or a record as themselves: their PDS forwards the report, so
// the moderators see who reported. A signed-out visitor reports an account or a public record, and unset files it in
// its own name; web limits those per address. Ozone refuses space records, so a record with no public version goes
// as its account (domains/moderation/subject.ts).
import { Elysia } from "elysia";
import { REASON_TYPE } from "../../domains/moderation/report.ts";
import { ownerOf, reportTarget } from "../../domains/moderation/subject.ts";
import { authz, type AuthzDeps } from "../../server/http/route-guards.ts";
import { ALWAYS, problem } from "../../server/http/problem.ts";
import { ReportBody, ReportedBody, ReportRefused, VisitorReportBody, VisitorReportRefused } from "./model.ts";
import type { RecordVersion, ReportPort, ServiceReportPort } from "./contracts.ts";

export type ReportDeps = AuthzDeps & {
  readonly report: ReportPort;
  readonly serviceReports: ServiceReportPort;
  readonly recordVersion: RecordVersion;
};

/** The comment a visitor's report carries: who filed it, how to reach them, the item, their words. */
/** The comment a member's report carries: the item when it went as its account, then their words. */
const memberComment = (note: string | undefined, details: string | undefined) =>
  [note, details].filter((line) => line !== undefined).join("\n") || undefined;

const visitorComment = (contact: string | undefined, note: string | undefined, details: string | undefined) =>
  [
    "Filed by unset for a signed-out visitor.",
    contact === undefined ? "No contact given." : `Contact: ${contact}`,
    ...(note === undefined ? [] : [note]),
    ...(details === undefined ? [] : [`Details: ${details}`]),
  ].join("\n");

export function reportRoutes({ sessions, authorizer, report, serviceReports, recordVersion }: ReportDeps) {
  return new Elysia({ name: "reports" })
    .use(authz({ sessions, authorizer }))
    .post(
      "/reports",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        body: ReportBody,
        response: {
          ...ALWAYS,
          201: ReportedBody,
          400: ReportRefused[400],
          401: ReportRefused[401],
          403: ReportRefused[403],
          502: ReportRefused[502],
          503: ReportRefused[503],
        },
        detail: {
          summary: "Report an account or a record to unset's moderators",
          description:
            "Sent through the caller's PDS to the moderation service, which sees who reported. A record goes at the " +
            "version its PDS serves now; one with no public version goes as its account, naming it. `self` for the " +
            "caller's own account or records. `reports_unavailable` when none is configured; `scope_missing` until a " +
            "member signed in before reports existed signs in again.",
          tags: ["reports"],
        },
      },
      async ({ session, body, status }) => {
        if (report === undefined) return status(503, problem(503, "reports_unavailable"));
        const target = await reportTarget(body.subject, recordVersion);
        if (target === undefined) return status(400, problem(400, "invalid_request"));
        const owner = target.subject.kind === "account" ? target.subject.did : ownerOf(target.subject.uri);
        if (owner === session.did) return status(400, problem(400, "self"));
        const comment = memberComment(target.note, body.details?.trim() || undefined);
        const sent = await report(session.did, target.subject, body.reason, comment);
        if (sent.ok) return status(201, { reported: true as const });
        switch (sent.failure) {
          case "session_ended":
            return status(401, problem(401, "session_ended"));
          case "scope_missing":
            return status(403, problem(403, "scope_missing"));
          case "pds_unreachable":
            return status(503, problem(503, "pds_unreachable"));
          default:
            return status(502, problem(502, "failed"));
        }
      },
    )
    .post(
      "/visitor-reports",
      {
        public: true,
        parse: "json",
        body: VisitorReportBody,
        response: {
          ...ALWAYS,
          201: ReportedBody,
          400: VisitorReportRefused[400],
          403: VisitorReportRefused[403],
          502: VisitorReportRefused[502],
          503: VisitorReportRefused[503],
        },
        detail: {
          summary: "Report an account or a public record for a signed-out visitor",
          description:
            "Filed with the moderation service in unset's own name, with the visitor's contact address when given. A " +
            "record goes at the version its PDS serves now; one with no public version goes as its account, naming " +
            "it. Web limits these per address. `reports_unavailable` when unset has no moderation service or identity.",
          tags: ["reports"],
        },
      },
      async ({ body, status }) => {
        if (serviceReports === undefined) return status(503, problem(503, "reports_unavailable"));
        const target = await reportTarget(body.subject, recordVersion);
        if (target === undefined) return status(400, problem(400, "invalid_request"));
        const filed = await serviceReports({
          subject: target.subject,
          reasonType: REASON_TYPE[body.reason],
          comment: visitorComment(body.contact, target.note, body.details?.trim() || undefined),
          automated: false,
        });
        if (filed === "filed") return status(201, { reported: true as const });
        return filed === "unavailable"
          ? status(503, problem(503, "reports_unavailable"))
          : status(502, problem(502, "failed"));
      },
    );
}
