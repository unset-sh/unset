// A member's own dealings with groups on unset's group host: which groups they are in, where they stand with one,
// joining, leaving and the member list. Each call carries service auth the member's PDS signs for that one method
// (com.atproto.server.getServiceAuth), so the host answers as it would the member themselves: it alone decides who is
// in a group and what their roles allow. requestJoin needs no atproto-proxy. Admitting someone is no method of the
// host's: it is the group writing their membership in its members space, so it goes as the group, with a token
// as-group.ts gets for the admin; the host refuses it for anyone with no request waiting (JoinRequestNotFound,
// group-host v0.13.0 crates/group-host/src/member_writes.rs). So is changing how people join, its config record in its
// meta space, and its avatar, a picture uploaded as the group that its about record holds.
import { lexicons } from "@atproto/lex-space";
import { tabsReadBy } from "../../../modules/communities/tabs.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { createVersionedRecord } from "../../../shared/documents/record-store.ts";
import type {
  CommunityMember,
  Joined,
  JoinPolicy,
  JoinRequest,
  MemberCommunities,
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
import { sessionAsking } from "../write-check.ts";
import { shownName } from "../../../shared/records/member-text.ts";
import { refusalOf } from "../pds/pds-errors.ts";
import { memberClient } from "../pds/repo-client.ts";
import { applyWrites, putRecord } from "../pds/space-client.ts";
import { uploadAsGroup } from "./group-upload.ts";
import { confirmEach, type HostedGroups } from "./hosted.ts";
import { answerDeadline, LIST_RECORDS, readIndex } from "./space-index.ts";

const CALL_TIMEOUT_MS = 10_000;
const PAGE = 100;
/** How long a list waits for its groups' own documents and handles together: one of them may have a slow server. */
const NAMES_WITHIN_MS = 3_000;

export const MEMBER_METHODS = {
  groups: "org.atgrp.internal.getActorGroups",
  group: "org.atgrp.internal.getGroup",
  members: "org.atgrp.internal.listMembers",
  join: "org.atgrp.requestJoin",
  leave: "org.atgrp.leaveGroup",
  cancel: "org.atgrp.cancelJoinRequest",
  deny: "org.atgrp.denyJoinRequest",
  records: LIST_RECORDS,
} as const;
const MEMBERSHIP = "org.atgrp.membership";
const ABOUT = "org.atgrp.about";
/** The most communities of one member read for one answer, by their DIDs' order. */
const MOST_COMMUNITIES = 1_000;
/** The most memberships read for the activity, newest first. */
const MOST_JOINED = 5_000;

/** A group's members space, where its memberships are. */
export const membersSpace = (group: Did) => `at:space/${group}/org.atgrp.members/self`;
/** A group's meta space, where its about and config records are. */
export const metaSpace = (group: Did) => `at:space/${group}/org.atgrp.meta/self`;

export type GroupMembershipOptions = {
  /** The host's public URL. */
  readonly url: URL;
  /** Its service DID. */
  readonly did: string;
  readonly pdsCall: PdsCall;
  /** Whether a DID is a group of this host, by its own document. */
  readonly hosted: HostedGroups;
  /** as-group.ts's ActAsGroup, which itself signs with memberServiceAuth here. */
  readonly asGroup: (
    member: Did,
    group: Did,
    space: string,
  ) => Promise<MemberResult<Parameters<typeof sessionAsking>[0]>>;
  /** The egress guard's libraryFetch. */
  readonly fetch: Fetch;
  /** Whether the caller's turn is held at this moment (shared/documents/page-lease.ts), asked as each write for the about leaves. */
  readonly stillHeld: () => Promise<boolean>;
};

type AboutRecord = Readonly<Record<string, unknown>>;

type Answer = {
  readonly status: number;
  readonly body: Record<string, unknown>;
};

const failed = (failure: MemberFailure) => ({ ok: false, failure }) as const;

const hostFailure = (failure: MemberFailure | "pds_unreachable"): MemberFailure =>
  failure === "pds_unreachable" ? "host_unreachable" : failure;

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

const isDone = ({ status }: Answer) => status >= 200 && status < 300;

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
    case "NotAuthorized":
    case "NotAssignable":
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

/** Service auth the member's PDS signs for one method on the host (com.atproto.server.getServiceAuth), by `deadline`. */
export async function memberServiceAuth(
  pdsCall: PdsCall,
  host: string,
  member: Did,
  method: string,
  deadline: AbortSignal = answerDeadline(),
): Promise<MemberResult<string>> {
  const auth = await pdsCall(
    {
      memo: new Map(),
      deadline,
      deadlineAt: performance.now() + CALL_TIMEOUT_MS,
    },
    member,
    async (agent) => (await agent.com.atproto.server.getServiceAuth({ aud: host, lxm: method })).data.token,
    { idempotent: true },
  );
  return auth.kind === "ok" ? { ok: true, value: auth.value } : failed(pdsFailure(auth));
}

/**
 * `raw` with every entry read by `read`; undefined when it is no list, or `read` cannot read one of them. Left out, the
 * list would be taken for whole without it.
 */
function listOf<T>(raw: unknown, read: (entry: Record<string, unknown>) => T | undefined): T[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list: T[] = [];
  for (const entry of raw as unknown[]) {
    const value = typeof entry === "object" && entry !== null ? read(entry as Record<string, unknown>) : undefined;
    if (value === undefined) return undefined;
    list.push(value);
  }
  return list;
}

/** The keys in a list of org.atgrp.internal.defs#roleRef. */
const rolesOf = (raw: unknown) => listOf(raw, ({ role }) => text(role));

/** A time as the host writes it; undefined when it is none. */
const timeOf = (raw: unknown): string | undefined => {
  const at = typeof raw === "string" ? Date.parse(raw) : Number.NaN;
  return Number.isNaN(at) ? undefined : new Date(at).toISOString();
};

/** Someone waiting to be let in, from the list beside the group in a getGroup answer (org.atgrp.defs#joinRequest). */
function requestOf({ member, createdAt, message }: Record<string, unknown>): JoinRequest | undefined {
  if (!isDid(member) || typeof createdAt !== "string" || timeOf(createdAt) === undefined) return undefined;
  if (message !== undefined && typeof message !== "string") return undefined;
  const said = text(message);
  return { did: member, createdAt, ...(said === undefined ? {} : { message: said }) };
}

/** One page of `field`, asked for with `asked`; undefined when it is no list of objects, or leads on to nowhere new. */
function pageOf(body: Record<string, unknown>, field: "groups" | "members", asked: string | undefined) {
  const { [field]: raw, cursor } = body;
  const entries = listOf(raw, (entry) => entry);
  if (entries === undefined || (cursor !== undefined && typeof cursor !== "string")) return undefined;
  if (cursor !== undefined && cursor === asked) return undefined;
  return { entries, ...(cursor === undefined || cursor === "" ? {} : { cursor }) };
}

export function createGroupMembership(options: GroupMembershipOptions): NonNullable<MembershipPort> {
  const hostFetch = boundAtprotoFetch(options.fetch);

  type Request = { readonly query?: Record<string, string>; readonly body?: Record<string, unknown> };

  /** Sends `method` with service auth `signed` for it; a query with `query`, a procedure with `body`. */
  const send = async (signed: string, method: string, request: Request, deadline: AbortSignal) => {
    const query = request.query === undefined ? "" : `?${new URLSearchParams(request.query).toString()}`;
    try {
      const response = await hostFetch(new URL(`/xrpc/${method}${query}`, options.url), {
        method: request.body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${signed}`,
          ...(request.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        signal: deadline,
      });
      const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      const answer = { status: response.status, body: typeof body === "object" && body !== null ? body : {} };
      return { ok: true as const, value: answer };
    } catch {
      return failed("host_unreachable");
    }
  };

  /** Asks `method` of the host as `member`. A refusal is an answer too. */
  const ask = async (member: Did, method: string, request: Request): Promise<MemberResult<Answer>> => {
    const deadline = answerDeadline();
    const auth = await memberServiceAuth(options.pdsCall, options.did, member, method, deadline);
    return auth.ok ? send(auth.value, method, request, deadline) : auth;
  };

  /** `ask`, for a method whose refusals the member is told as they are. */
  const call = async (...asked: Parameters<typeof ask>): Promise<MemberResult<Answer>> => {
    const answer = await ask(...asked);
    return answer.ok && !isDone(answer.value) ? failed(refusal(answer.value)) : answer;
  };

  /**
   * A group's about record, read as `member` and written with `session`, as versions (shared/documents/record-store.ts). A space
   * write takes no swap, so a save is one only inside the caller's turn (modules/communities): `session` asks for it.
   */
  const aboutAs = (member: Did, session?: Parameters<typeof memberClient>[0]) => {
    const load = async (group: Did) => {
      const space = metaSpace(group);
      const answer = await call(member, MEMBER_METHODS.records, {
        query: { group, space, collection: ABOUT, limit: String(PAGE) },
      });
      if (!answer.ok) return answer;
      const records = Array.isArray(answer.value.body.records) ? (answer.value.body.records as unknown[]) : [];
      const about = records
        .map((each) => (each ?? {}) as { uri?: unknown; repo?: unknown; cid?: unknown; value?: unknown })
        .find(({ uri, repo }) => repo === group && uri === `${space}/${group}/${ABOUT}/self`);
      // Every group is founded with one that names it; without it there is nothing to change.
      if (typeof about?.cid !== "string" || text((about.value as AboutRecord | null)?.displayName) === undefined)
        return { ok: false as const, failure: "failed" as const };
      return { ok: true as const, value: about.value as AboutRecord, cid: about.cid };
    };
    return createVersionedRecord<AboutRecord, MemberFailure>({
      load,
      async save(group, build) {
        const read = await load(group);
        if (!read.ok) return read;
        const built = build(read.value, read.cid);
        if (!built.ok) return built;
        if (session === undefined) return { ok: false, failure: "host_unreachable" };
        try {
          const at = { collection: ABOUT, rkey: "self" };
          const written = await putRecord(memberClient(session, group), metaSpace(group), at, built.record);
          return { ok: true, cid: text(written) ?? "" };
        } catch (error) {
          const { status = 502, name } = refusalOf(error);
          return { ok: false, failure: refusal({ status, body: { error: name } }) };
        }
      },
    });
  };

  return {
    async communitiesOf(member) {
      const deadline = answerDeadline();
      const auth = await memberServiceAuth(options.pdsCall, options.did, member, MEMBER_METHODS.groups, deadline);
      if (!auth.ok) return auth;
      const listed: MemberCommunity[] = [];
      /** Those that are this host's, by their verified handles; more follow when `more`, or when a lookup got no answer. */
      const answered = async (more: boolean): Promise<MemberResult<MemberCommunities>> => {
        const { confirmed, unheard } = await confirmEach(
          listed,
          options.hosted,
          AbortSignal.any([deadline, AbortSignal.timeout(NAMES_WITHIN_MS)]),
        );
        if (confirmed.length === 0 && unheard > 0) return failed("host_unreachable");
        const communities = confirmed.map(({ group, handle }) => ({ ...group, handle }));
        return { ok: true, value: { communities, more: more || unheard > 0 } };
      };
      let cursor: string | undefined;
      for (let read = 0; read < MOST_COMMUNITIES; read += PAGE) {
        const query = { actor: member, limit: String(PAGE), ...(cursor === undefined ? {} : { cursor }) };
        const answer = await send(auth.value, MEMBER_METHODS.groups, { query }, deadline);
        if (!answer.ok) return answer;
        if (!isDone(answer.value)) return failed(refusal(answer.value));
        const page = pageOf(answer.value.body, "groups", cursor);
        if (page === undefined) return failed("failed");
        for (const view of page.entries) {
          const handle = text(view.handle);
          if (!isDid(view.did) || handle === undefined) return failed("failed");
          const displayName = text(shownName(text(view.displayName) ?? ""));
          listed.push({ did: view.did, handle, ...(displayName === undefined ? {} : { displayName }) });
        }
        cursor = page.cursor;
        if (cursor === undefined) return answered(false);
      }
      return answered(true);
    },

    async standing(member, group) {
      const answer = await call(member, MEMBER_METHODS.group, {
        query: { group },
      });
      if (!answer.ok) return answer;
      const view = answer.value.body.group as Record<string, unknown> | undefined;
      if (view?.did !== group) return failed("failed");
      if (view.deactivated === true) return failed("not_found");
      // Without it the host has not said where they stand, which is not that they stand outside.
      if (typeof view.viewer !== "object" || view.viewer === null) return failed("failed");
      const viewer = view.viewer as Record<string, unknown>;
      const roles = rolesOf(viewer.roles);
      if (roles === undefined || !Array.isArray(viewer.actions)) return failed("failed");
      const admits = viewer.actions.includes("admit");
      const requests = admits ? listOf(answer.value.body.joinRequests, requestOf) : undefined;
      if (admits && requests === undefined) return failed("failed");
      const policy = text(view.joinPolicy);
      const count = view.memberCount;
      const standing: Standing = {
        status: viewer.member === true ? "member" : viewer.request === undefined ? "none" : "pending",
        ...(policy !== undefined && JOIN_POLICIES.includes(policy) ? { joinPolicy: policy as JoinPolicy } : {}),
        ...(typeof count === "number" && Number.isInteger(count) && count >= 0 ? { memberCount: count } : {}),
        admits,
        tabs: tabsReadBy(viewer.member === true ? roles : []),
        ...(requests === undefined ? {} : { requests }),
        // The host answers the newest hundred, and does not say whether more wait behind them.
        ...(requests !== undefined && requests.length >= PAGE ? { moreRequests: true as const } : {}),
      };
      return { ok: true, value: standing };
    },

    async join(member, group, message) {
      const answer = await call(member, MEMBER_METHODS.join, {
        body: { group, ...(message === undefined ? {} : { message }) },
      });
      if (!answer.ok) return answer;
      const { status } = answer.value.body;
      if (status !== "admitted" && status !== "pending") return failed("failed");
      return { ok: true, value: status === "admitted" ? "member" : "pending" };
    },

    async leave(member, group) {
      const left = await ask(member, MEMBER_METHODS.leave, {
        body: { group },
      });
      if (!left.ok) return left;
      if (isDone(left.value)) return { ok: true, value: null };
      if (left.value.body.error !== "NotAMember") return failed(refusal(left.value));
      // Not a member: what they leave is their waiting request, and with none there is nothing left to undo.
      const cancelled = await ask(member, MEMBER_METHODS.cancel, {
        body: { group },
      });
      if (!cancelled.ok) return cancelled;
      return isDone(cancelled.value) || cancelled.value.body.error === "JoinRequestNotFound"
        ? { ok: true, value: null }
        : failed(refusal(cancelled.value));
    },

    async answer(member, group, requester, admit) {
      if (!admit) {
        const denied = await call(member, MEMBER_METHODS.deny, { body: { group, member: requester } });
        return denied.ok ? { ok: true, value: null } : denied;
      }
      const space = membersSpace(group);
      const session = await options.asGroup(member, group, space);
      if (!session.ok) return session;
      try {
        await applyWrites(memberClient(session.value, group), space, [
          lexicons.com.atproto.space.applyWrites.create.$build({
            collection: MEMBERSHIP,
            // did_rkey: a did:web's encoded port written plain.
            rkey: requester.replaceAll("%3A", ":"),
            // The host gives everyone the member role whatever else they hold; it is the one new members get.
            value: { $type: MEMBERSHIP, roles: ["member"], createdAt: new Date().toISOString() },
          }),
        ]);
        return { ok: true, value: null };
      } catch (error) {
        const { status = 502, name } = refusalOf(error);
        return failed(refusal({ status, body: { error: name } }));
      }
    },

    async setJoinPolicy(member, group, joinPolicy) {
      const space = metaSpace(group);
      const session = await options.asGroup(member, group, space);
      if (!session.ok) return session;
      try {
        const at = { collection: "org.atgrp.config", rkey: "self" };
        await putRecord(memberClient(session.value, group), space, at, { $type: at.collection, joinPolicy });
        return { ok: true, value: null };
      } catch (error) {
        const { status = 502, name } = refusalOf(error);
        return failed(refusal({ status, body: { error: name } }));
      }
    },

    async avatar(member, group) {
      const about = await aboutAs(member).load(group);
      if (!about.ok) return failed(hostFailure(about.failure));
      const file = (about.value as AboutRecord).avatar as { ref?: { $link?: unknown } } | undefined;
      const avatar = text(file?.ref?.$link);
      return { ok: true, value: { cid: about.cid, ...(avatar === undefined ? {} : { avatar }) } };
    },

    async setAvatar(member, group, webp, cid) {
      const asked = await options.asGroup(member, group, metaSpace(group));
      if (!asked.ok) return asked;
      const session = sessionAsking(asked.value, async () => {
        if (!(await options.stillHeld())) throw new Error("the about's turn is lost");
      });
      let avatar: Record<string, unknown> | undefined;
      if (webp !== null) {
        const uploaded = await uploadAsGroup(session, group, webp);
        if (!uploaded.ok) return "code" in uploaded ? uploaded : failed(hostFailure(uploaded.failure));
        avatar = { ...uploaded.file };
      }
      const saved = await aboutAs(member, session).save(group, { cid, fields: ["avatar"] }, (existing) => {
        const { avatar: _old, ...about } = existing as AboutRecord;
        return { ...about, ...(avatar === undefined ? {} : { avatar }) };
      });
      if (saved.ok) return { ok: true, value: null };
      return saved.failure === "conflict" ? { ok: false, code: "conflict" } : failed(hostFailure(saved.failure));
    },

    async joined(member, group) {
      const space = membersSpace(group);
      const prefix = `${space}/${group}/${MEMBERSHIP}/`;
      const deadline = answerDeadline();
      const auth = await memberServiceAuth(options.pdsCall, options.did, member, MEMBER_METHODS.records, deadline);
      if (!auth.ok) return auth;
      const joined: Joined[] = [];
      let read = 0;
      let more = false;
      let unreadable = false;
      const index = { fetch: hostFetch, url: options.url, bearer: auth.value, deadline };
      const failure = await readIndex(index, { group, space, collection: MEMBERSHIP }, (records) => {
        if (read >= MOST_JOINED) {
          more = records.length > 0;
          return !more;
        }
        read += records.length;
        for (const { uri, repo, value } of records) {
          if (repo !== group || !uri.startsWith(prefix)) continue;
          const did = uri.slice(prefix.length);
          const createdAt = timeOf((value as { createdAt?: unknown } | null)?.createdAt);
          unreadable ||= !isDid(did) || createdAt === undefined;
          if (isDid(did) && createdAt !== undefined) joined.push({ did, createdAt });
        }
        return !unreadable;
      });
      if (failure !== undefined) return failed(failure === "no_space" ? "failed" : failure);
      if (unreadable) return failed("failed");
      return { ok: true, value: { joined, more } };
    },

    async members(member, group, cursor) {
      const answer = await call(member, MEMBER_METHODS.members, {
        query: { group, limit: String(PAGE), ...(cursor === undefined ? {} : { cursor }) },
      });
      if (!answer.ok) return answer;
      const page = pageOf(answer.value.body, "members", cursor);
      if (page === undefined) return failed("failed");
      const members: CommunityMember[] = [];
      for (const { actor, roles } of page.entries) {
        const did = (actor as { did?: unknown } | null | undefined)?.did;
        // Left out, someone in the community would be missing from its list.
        const keys = rolesOf(roles);
        if (!isDid(did) || keys === undefined) return failed("failed");
        members.push({ did, roles: keys });
      }
      return { ok: true, value: { members, ...(page.cursor === undefined ? {} : { cursor: page.cursor }) } };
    },
  };
}
