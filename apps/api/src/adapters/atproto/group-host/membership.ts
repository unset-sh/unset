// A member's own dealings with groups on unset's group host (bluesky-social/group-host 0.13.0): which groups they are
// in, where they stand with one, joining, leaving and the member list. Each call carries service auth the member's PDS
// signs for that one method (com.atproto.server.getServiceAuth, aud the host's DID, lxm the method), so the host
// answers as it would the member themselves: it alone decides who is in a group and what their roles allow.
// requestJoin needs no atproto-proxy; the host takes the member's service auth directly (crates/group-host
// group_join.rs, `signed_in`).
import type { Did } from "../../../domains/identity/index.ts";
import type {
  CommunityMember,
  JoinPolicy,
  MemberCommunity,
  MemberFailure,
  MemberResult,
  MembershipPort,
  Standing,
} from "../../../modules/communities/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import type { PdsResult } from "../pds/pds-call.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";

const CALL_TIMEOUT_MS = 10_000;
const PAGE = 100;

export const MEMBER_METHODS = {
  groups: "org.atgrp.internal.getActorGroups",
  group: "org.atgrp.internal.getGroup",
  members: "org.atgrp.internal.listMembers",
  join: "org.atgrp.requestJoin",
  leave: "org.atgrp.leaveGroup",
  cancel: "org.atgrp.cancelJoinRequest",
} as const;

export type GroupMembershipOptions = {
  /** The host's public URL. */
  readonly url: URL;
  /** Its service DID. */
  readonly did: string;
  readonly pdsCall: PdsCall;
  /** The egress guard's libraryFetch. */
  readonly fetch: Fetch;
};

type Answer = {
  readonly status: number;
  readonly body: Record<string, unknown>;
};

const failed = <T>(failure: MemberFailure): MemberResult<T> => ({
  ok: false,
  failure,
});

const pdsFailure = (result: Exclude<PdsResult<unknown>, { kind: "ok" }>): MemberFailure => {
  switch (result.kind) {
    case "transient":
      return "host_unreachable";
    case "auth_dead":
      return "session_ended";
    case "scope_missing":
      return "scope_missing";
    default:
      return "failed";
  }
};

/** What a refusal from the host means for the member. */
function refusal(answer: Answer): MemberFailure {
  if (answer.status >= 500) return "host_unreachable";
  switch (answer.body.error) {
    case "GroupNotFound":
      return "not_found";
    case "JoinClosed":
      return "join_closed";
    case "LastConfigurer":
      return "last_admin";
    case "Forbidden":
    case "NotAMember":
    case "JoinRequestNotFound":
      return "forbidden";
    default:
      return "failed";
  }
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;
const isDid = (value: unknown): value is Did => typeof value === "string" && value.startsWith("did:");
const JOIN_POLICIES: readonly string[] = ["open", "approval", "invite"] satisfies JoinPolicy[];

/** Service auth the member's PDS signs for one method on the host (com.atproto.server.getServiceAuth). */
export async function memberServiceAuth(
  pdsCall: PdsCall,
  host: string,
  member: Did,
  method: string,
): Promise<MemberResult<string>> {
  const auth = await pdsCall(
    {
      memo: new Map(),
      deadline: AbortSignal.timeout(CALL_TIMEOUT_MS),
      deadlineAt: performance.now() + CALL_TIMEOUT_MS,
    },
    member,
    async (agent) => (await agent.com.atproto.server.getServiceAuth({ aud: host, lxm: method })).data.token,
    { idempotent: true },
  );
  return auth.kind === "ok" ? { ok: true, value: auth.value } : failed(pdsFailure(auth));
}

export function createGroupMembership(options: GroupMembershipOptions): NonNullable<MembershipPort> {
  const hostFetch = boundAtprotoFetch(options.fetch);

  /** Calls `method` on the host as `member`; a query with `query`, a procedure with `body`. */
  const call = async (
    member: Did,
    method: string,
    request: {
      readonly query?: Record<string, string>;
      readonly body?: Record<string, unknown>;
    },
  ): Promise<MemberResult<Answer>> => {
    const auth = await memberServiceAuth(options.pdsCall, options.did, member, method);
    if (!auth.ok) return auth;
    const query = request.query === undefined ? "" : `?${new URLSearchParams(request.query)}`;
    try {
      const response = await hostFetch(new URL(`/xrpc/${method}${query}`, options.url), {
        method: request.body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${auth.value}`,
          ...(request.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const answer = {
        status: response.status,
        body: typeof body === "object" && body !== null ? body : {},
      };
      return response.ok ? { ok: true, value: answer } : failed(refusal(answer));
    } catch {
      return failed("host_unreachable");
    }
  };

  return {
    async communitiesOf(member) {
      const answer = await call(member, MEMBER_METHODS.groups, {
        query: { actor: member, limit: String(PAGE) },
      });
      if (!answer.ok) return answer;
      const groups = Array.isArray(answer.value.body.groups) ? (answer.value.body.groups as unknown[]) : [];
      const listed: MemberCommunity[] = [];
      for (const group of groups) {
        if (typeof group !== "object" || group === null) continue;
        const view = group as Record<string, unknown>;
        const handle = text(view.handle);
        if (!isDid(view.did) || handle === undefined) continue;
        const displayName = text(view.displayName);
        listed.push({
          did: view.did,
          handle,
          ...(displayName === undefined ? {} : { displayName }),
        });
      }
      return { ok: true, value: listed };
    },

    async standing(member, group) {
      const answer = await call(member, MEMBER_METHODS.group, {
        query: { group },
      });
      if (!answer.ok) return answer;
      const view = answer.value.body.group as Record<string, unknown> | undefined;
      if (view === undefined || view.deactivated === true) return failed("not_found");
      const viewer = (view.viewer ?? {}) as Record<string, unknown>;
      const actions = Array.isArray(viewer.actions) ? viewer.actions : [];
      const policy = text(view.joinPolicy);
      const count = view.memberCount;
      const standing: Standing = {
        status: viewer.member === true ? "member" : viewer.request === undefined ? "none" : "pending",
        ...(policy !== undefined && JOIN_POLICIES.includes(policy) ? { joinPolicy: policy as JoinPolicy } : {}),
        ...(typeof count === "number" && Number.isInteger(count) && count >= 0 ? { memberCount: count } : {}),
        admits: actions.includes("admit"),
      };
      return { ok: true, value: standing };
    },

    async join(member, group) {
      const answer = await call(member, MEMBER_METHODS.join, {
        body: { group },
      });
      if (!answer.ok) return answer;
      return {
        ok: true,
        value: answer.value.body.status === "admitted" ? "member" : "pending",
      };
    },

    async leave(member, group) {
      const left = await call(member, MEMBER_METHODS.leave, {
        body: { group },
      });
      if (left.ok) return { ok: true, value: null };
      if (left.failure !== "forbidden") return left;
      // Not a member: what they leave is their waiting request, and with none there is nothing left to undo.
      const cancelled = await call(member, MEMBER_METHODS.cancel, {
        body: { group },
      });
      return cancelled.ok || cancelled.failure === "forbidden" ? { ok: true, value: null } : cancelled;
    },

    async members(member, group) {
      const answer = await call(member, MEMBER_METHODS.members, {
        query: { group, limit: String(PAGE) },
      });
      if (!answer.ok) return answer;
      const rows = Array.isArray(answer.value.body.members) ? (answer.value.body.members as unknown[]) : [];
      const members: CommunityMember[] = [];
      for (const row of rows) {
        if (typeof row !== "object" || row === null) continue;
        const { actor, roles } = row as {
          actor?: Record<string, unknown>;
          roles?: unknown;
        };
        if (!isDid(actor?.did)) continue;
        const handle = text(actor.handle);
        const keys = Array.isArray(roles)
          ? roles.flatMap((role) => {
              const key = (role as { role?: unknown } | null)?.role;
              return typeof key === "string" ? [key] : [];
            })
          : [];
        members.push({
          did: actor.did,
          ...(handle === undefined ? {} : { handle }),
          roles: keys,
        });
      }
      return { ok: true, value: members };
    },
  };
}
