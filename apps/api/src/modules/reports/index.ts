// Reporting an account to unset's moderators (Ozone), as the caller: their PDS forwards the report, so the moderators
// see who reported. Only accounts: Ozone refuses space records as subjects (deploy/services/ozone/README.md).
import { Elysia } from "elysia";
import type { Did } from "../../domains/identity/index.ts";
import { authz, type AuthzDeps } from "../../server/authz.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import { ReportBody, ReportedBody, ReportRefused } from "./model.ts";
import type { ReportPort } from "./contracts.ts";

export type ReportDeps = AuthzDeps & { readonly report: ReportPort };

export function reportRoutes({ sessions, authorizer, report }: ReportDeps) {
  return new Elysia({ name: "reports" }).use(authz({ sessions, authorizer })).post(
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
        summary: "Report an account to unset's moderators",
        description:
          "Sent through the caller's PDS to the moderation service, which sees who reported. `reports_unavailable` " +
          "when none is configured; `scope_missing` until a member signed in before reports existed signs in again.",
        tags: ["reports"],
      },
    },
    async ({ session, body, status }) => {
      if (body.subject === session.did) return status(400, problem(400, "self"));
      if (report === undefined) return status(503, problem(503, "reports_unavailable"));
      const sent = await report(session.did, body.subject as Did, body.reason, body.details?.trim() || undefined);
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
  );
}
