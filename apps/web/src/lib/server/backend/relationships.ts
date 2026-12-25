import type { ReportReason } from "../../profile/report.ts";
import type { ErrorCode } from "../../errors/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, type CodesOf } from "./responses.ts";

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
  session_ended: "login.reconnect",
  scope_missing: "graph.sign_in_again",
  forbidden: "profile.forbidden",
  untrusted_origin: "profile.forbidden",
  invalid_request: "graph.unavailable",
  self: "graph.unavailable",
  inbox_missing: "graph.inbox_missing",
  requests_closed: "graph.requests_closed",
  blocked: "graph.blocked",
  chosen_full: "graph.chosen_full",
  already_friends: "graph.already_friends",
  friendship_changed: "graph.friendship_changed",
  new_member_limit: "graph.new_member_limit",
  trust_unavailable: "graph.unavailable",
  not_found: "http.not_found",
  busy: "graph.unavailable",
  failed: "graph.unavailable",
  pds_unreachable: "graph.unavailable",
  authorization_unavailable: "graph.unavailable",
} as const satisfies Record<GraphCodes, ErrorCode>;

const REPORT = {
  no_session: "login.session_ended",
  session_ended: "login.reconnect",
  scope_missing: "report.sign_in_again",
  forbidden: "profile.forbidden",
  invalid_request: "report.unavailable",
  self: "report.unavailable",
  failed: "report.refused",
  pds_unreachable: "report.unavailable",
  authorization_unavailable: "report.unavailable",
  reports_unavailable: "report.unavailable",
} as const satisfies Record<ReportCodes, ErrorCode>;

const VISITOR_REPORT = {
  invalid_request: "report.unavailable",
  failed: "report.refused",
  reports_unavailable: "report.unavailable",
} as const satisfies Record<VisitorReportCodes, ErrorCode>;

export function createRelationships(client: BackendClient) {
  const { api, as } = client;
  return {
    /** The member's follow and friendship with `did` (none, asked and waiting, or accepted), and whether they blocked or muted it. */
    relationship: (token: string, did: string, deadline: AbortSignal) =>
      answer(
        () => api.users({ actor: did }).relationship.get(as(token, deadline)),
        GRAPH,
        ({ follow, friend, friendship, blocked, muted }) => ({
          follow,
          friend,
          ...(friendship === undefined ? {} : { friendship }),
          blocked,
          muted,
        }),
      ),

    /** The accounts the member blocked and muted, named where their profiles read. */
    hidden: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.hidden.get(as(token, deadline)),
        GRAPH,
        (data) => ({ blocked: data.blocked, muted: data.muted }),
      ),

    /** Requests and notices others left for the member, read now. The first part of it, or the one `cursor` asks for. */
    inbox: (token: string, deadline: AbortSignal, cursor?: string) =>
      answer(
        () => api.me.inbox.get({ ...as(token, deadline), query: cursor === undefined ? {} : { cursor } }),
        GRAPH,
        (data) => ({ inbox: data }),
      ),

    /** Any account's DID and handle, by handle or DID; it need not use unset. */
    identity: (actor: string, token: string, deadline: AbortSignal) =>
      answer(
        () => api.users({ actor }).identity.get(as(token, deadline)),
        GRAPH,
        (data) => data,
      ),

    /** Who the member picked for their "People I choose" pages, by DID. */
    chosen: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.chosen.get(as(token, deadline)),
        GRAPH,
        (data) => ({ members: data.members }),
      ),

    /**
     * Follows `did` or asks them to be friends (`ask: true`), or withdraws or ends it; `waiting` as in `setChosen`.
     * `friendship`: the only one to end, as the page showed it.
     */
    relate: (
      token: string,
      did: string,
      kind: "follow" | "friend",
      ask: boolean,
      deadline: AbortSignal,
      friendship?: string,
    ) =>
      answer(
        () => {
          const at = api.users({ actor: did })({ kind });
          const query = friendship === undefined ? {} : { friendship };
          return ask ? at.put(undefined, as(token, deadline)) : at.delete(undefined, { ...as(token, deadline), query });
        },
        GRAPH,
        (done) => ({
          state: done.state,
          ...("waiting" in done && done.waiting ? { waiting: done.waiting } : {}),
          ...("friendship" in done && done.friendship !== undefined ? { friendship: done.friendship } : {}),
        }),
      ),

    /** Blocks or mutes `did` (`on: true`), or lifts it; `waiting` as in `setChosen`. */
    setSafety: (token: string, did: string, which: "block" | "mute", on: boolean, deadline: AbortSignal) =>
      answer(
        () => {
          const at = api.users({ actor: did })[which];
          return on ? at.put(undefined, as(token, deadline)) : at.delete(undefined, as(token, deadline));
        },
        GRAPH,
        (data) => (data.waiting ? { on: data.on, waiting: data.waiting } : { on: data.on }),
      ),

    /** Reports an account (DID) or one record (at:// URI) to unset's moderators, as the member. */
    report: (
      token: string,
      subject: string,
      reason: ReportReason,
      details: string | undefined,
      deadline: AbortSignal,
    ) =>
      answer(
        () => api.reports.post({ subject, reason, ...(details === undefined ? {} : { details }) }, as(token, deadline)),
        REPORT,
      ),

    /** Files a signed-out visitor's report of an account (DID) or one record (at:// URI) in unset's own name. */
    visitorReport: (report: Api["visitor-reports"]["post"]["body"], deadline: AbortSignal) =>
      answer(() => api["visitor-reports"].post(report, { fetch: { signal: deadline } }), VISITOR_REPORT),

    /**
     * Adds `did` to who the member picked (`on: true`), or takes it off; anyone on the network. `waiting`: it holds on
     * unset, and the member's data server is still to be told.
     */
    setChosen: (token: string, did: string, on: boolean, deadline: AbortSignal) =>
      answer(
        () => {
          const at = api.me.chosen({ did });
          return on ? at.put(undefined, as(token, deadline)) : at.delete(undefined, as(token, deadline));
        },
        GRAPH,
        ({ waiting }) => (waiting ? { waiting } : {}),
      ),

    /** Approves or denies the one friend request the inbox called `request`; `waiting` as in `setChosen`. */
    answer: (token: string, did: string, request: string, approved: boolean, deadline: AbortSignal) =>
      answer(
        () =>
          api.me.inbox.answers.post(
            { did, kind: "friend", request, answer: approved ? "approved" : "denied" },
            as(token, deadline),
          ),
        GRAPH,
        ({ waiting }) => (waiting ? { waiting } : {}),
      ),
  };
}
