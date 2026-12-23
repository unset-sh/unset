import type { ErrorCode } from "../../errors/index.ts";
import type { Accounts } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

type RelationshipMethods =
  | "relationship"
  | "relate"
  | "setSafety"
  | "hidden"
  | "report"
  | "visitorReport"
  | "inbox"
  | "identity"
  | "chosen"
  | "setChosen"
  | "answer";

type GraphCodes = CodesOf<
  | Api["users"][":actor"]["relationship"]["get"]
  | Api["users"][":actor"][":kind"]["put"]
  | Api["users"][":actor"][":kind"]["delete"]
  | Api["me"]["inbox"]["get"]
  | Api["me"]["inbox"]["answers"]["post"]
  | Api["users"][":actor"]["block"]["put"]
  | Api["users"][":actor"]["block"]["delete"]
  | Api["users"][":actor"]["mute"]["put"]
  | Api["users"][":actor"]["mute"]["delete"]
  | Api["me"]["hidden"]["get"]
  | Api["me"]["chosen"]["get"]
  | Api["users"][":actor"]["identity"]["get"]
  | Api["me"]["chosen"][":did"]["put"]
  | Api["me"]["chosen"][":did"]["delete"]
>;
type ReportCodes = CodesOf<Api["reports"]["post"]>;
type VisitorReportCodes = CodesOf<Api["visitor-reports"]["post"]>;

const GRAPH = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "login.scope_insufficient",
  forbidden: "profile.forbidden",
  untrusted_origin: "profile.forbidden",
  invalid_request: "graph.unavailable",
  self: "graph.unavailable",
  inbox_missing: "graph.inbox_missing",
  requests_closed: "graph.requests_closed",
  blocked: "graph.blocked",
  chosen_full: "graph.chosen_full",
  new_member_limit: "graph.new_member_limit",
  trust_unavailable: "graph.unavailable",
  not_found: "http.not_found",
  failed: "graph.unavailable",
  pds_unreachable: "graph.unavailable",
  authorization_unavailable: "graph.unavailable",
} as const satisfies Record<GraphCodes, ErrorCode>;

const REPORT = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "report.sign_in_again",
  forbidden: "profile.forbidden",
  invalid_request: "report.unavailable",
  self: "report.unavailable",
  failed: "report.unavailable",
  pds_unreachable: "report.unavailable",
  authorization_unavailable: "report.unavailable",
  reports_unavailable: "report.unavailable",
} as const satisfies Record<ReportCodes, ErrorCode>;

const VISITOR_REPORT = {
  invalid_request: "report.unavailable",
  failed: "report.unavailable",
  reports_unavailable: "report.unavailable",
} as const satisfies Record<VisitorReportCodes, ErrorCode>;

export function createRelationships(client: BackendClient): Pick<Accounts, RelationshipMethods> {
  const { api, as } = client;

  return {
    relationship: (token, did, deadline) =>
      call(async () => {
        const result = await api.users({ actor: did }).relationship.get(as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        const { follow, friend, blocked, muted } = result.data;
        return { ok: true, follow, friend, blocked, muted };
      }),

    relate: (token, did, kind, ask, deadline) =>
      call(async () => {
        const at = api.users({ actor: did })({ kind });
        const result = ask
          ? await at.put(undefined, as(token, deadline))
          : await at.delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        const { state, waiting } = result.data;
        return waiting ? { ok: true, state, waiting } : { ok: true, state };
      }),

    setSafety: (token, did, which, on, deadline) =>
      call(async () => {
        const at = api.users({ actor: did })[which];
        const result = on
          ? await at.put(undefined, as(token, deadline))
          : await at.delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        const { on: held, waiting } = result.data;
        return waiting ? { ok: true, on: held, waiting } : { ok: true, on: held };
      }),

    hidden: (token, deadline) =>
      call(async () => {
        const result = await api.me.hidden.get(as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, blocked: result.data.blocked, muted: result.data.muted };
      }),

    report: (token, subject, reason, details, deadline) =>
      call(async () => {
        const result = await api.reports.post(
          { subject, reason, ...(details === undefined ? {} : { details }) },
          as(token, deadline),
        );
        if (result.error) return mapped(result.error, REPORT);
        return { ok: true };
      }),

    visitorReport: (report, deadline) =>
      call(async () => {
        const result = await api["visitor-reports"].post(report, { fetch: { signal: deadline } });
        if (result.error) return mapped(result.error, VISITOR_REPORT);
        return { ok: true };
      }),

    inbox: (token, deadline, cursor) =>
      call(async () => {
        const query = cursor === undefined ? {} : { cursor };
        const result = await api.me.inbox.get({ ...as(token, deadline), query });
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, inbox: result.data };
      }),

    identity: (actor, token, deadline) =>
      call(async () => {
        const result = await api.users({ actor }).identity.get(as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, ...result.data };
      }),

    chosen: (token, deadline) =>
      call(async () => {
        const result = await api.me.chosen.get(as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true, members: result.data.members };
      }),

    setChosen: (token, did, on, deadline) =>
      call(async () => {
        const at = api.me.chosen({ did });
        const result = on
          ? await at.put(undefined, as(token, deadline))
          : await at.delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, GRAPH);
        return result.data.waiting ? { ok: true, waiting: true } : { ok: true };
      }),

    answer: (token, did, approved, deadline) =>
      call(async () => {
        const result = await api.me.inbox.answers.post(
          { did, kind: "friend", answer: approved ? "approved" : "denied" },
          as(token, deadline),
        );
        if (result.error) return mapped(result.error, GRAPH);
        return { ok: true };
      }),
  };
}
