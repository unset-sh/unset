// What the community routes call: founding one on the group host for the caller. No Elysia here.
import type { Did } from "../../shared/identity/index.ts";
import type { PublicCard } from "../../shared/documents/public-page.ts";
import type { CardRepo } from "../../shared/documents/card-repo.ts";
import type { JoinForm } from "./join-form.ts";
import type { RoleTab, TabName } from "./tabs.ts";

export type { JoinForm };

export type NewCommunity = {
  /** The handle's first label; the host's handle domain follows it. */
  readonly name: string;
  readonly displayName: string;
  readonly description?: string;
  readonly joinPolicy: JoinPolicy;
};

export type FoundFailure =
  | "handle_taken"
  | "not_allowed"
  | "scope_missing"
  | "session_ended"
  | "host_unreachable"
  | "invalid"
  /** The host answered in a way unset could not use. */
  | "failed"
  /** The group exists with the member as its founder, but unset's grant on it could not be kept. */
  | "incomplete";

export type FoundOutcome =
  | { readonly ok: true; readonly did: Did; readonly handle: string }
  | { readonly ok: false; readonly failure: FoundFailure };

/** A community as anyone sees it. Without `about`, its group lets only members read who it is. */
export type CommunityView = {
  readonly did: Did;
  readonly handle: string;
  readonly about?: { readonly displayName: string; readonly description?: string; readonly avatar?: string };
};

export type CommunityRead =
  | { readonly ok: true; readonly community: CommunityView }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" };

/** A community by its handle or DID; undefined when unset has no group host or no service identity. */
export type CommunityDirectoryPort = ((actor: string) => Promise<CommunityRead>) | undefined;

/** The DIDs of up to `limit` communities unset holds a grant on, newest first. Throws when it cannot be read. */
export type CommunityListPort = (limit: number) => Promise<readonly string[]>;

/** How many communities GET /communities reads from the host, and how many public ones it answers. */
export const LISTED_READ = 24;
export const LISTED_ANSWER = 12;

/**
 * Founds a community; `handleDomain` is what follows its name in the handle (such as `.c.unset.name`), undefined while
 * the host cannot say. Undefined when unset has no group host or no service identity.
 */
export type FoundingPort =
  | (((member: Did, community: NewCommunity) => Promise<FoundOutcome>) & {
      readonly handleDomain: () => Promise<string | undefined>;
    })
  | undefined;

/** Why the group host could not answer for a member. */
export type MemberFailure =
  | "scope_missing"
  | "session_ended"
  | "host_unreachable"
  /** No group of this host, or one switched off. */
  | "not_found"
  /** The group takes new members only by invitation. */
  | "join_closed"
  /** The member's roles do not let them do this, such as listing the members of a group they are not in. */
  | "forbidden"
  /** The member is the group's only admin, so cannot leave. */
  | "last_admin"
  | "failed";

export type MemberResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: MemberFailure };

/** A group the member is in, as the host lists it. */
export type MemberCommunity = {
  readonly did: Did;
  readonly handle: string;
  readonly displayName?: string;
};

export type JoinPolicy = "open" | "approval" | "invite";

/** Where the member stands with a group: in it, waiting on their request, or neither. */
export type Standing = {
  readonly status: "member" | "pending" | "none";
  readonly joinPolicy?: JoinPolicy;
  /** Only to members. */
  readonly memberCount?: number;
  /** Whether their roles let them admit people, so see and answer requests. */
  readonly admits: boolean;
  /** The card tabs their roles read, widest first: Public alone for anyone not in the group. */
  readonly tabs: readonly TabName[];
  /** The newest hundred requests waiting, as the host lists them; only to one who admits. */
  readonly requests?: readonly JoinRequest[];
  /** There are a hundred, so older ones may wait behind them: they come up as these are answered. */
  readonly moreRequests?: true;
};

/** Someone asking to join. */
export type JoinRequest = {
  readonly did: Did;
  readonly createdAt: string;
  /** What they wrote with the request: their answers to the join form's questions. */
  readonly message?: string;
};

export type Joined = { readonly did: Did; readonly createdAt: string };

export type CommunityMember = {
  readonly did: Did;
  readonly roles: readonly string[];
};

/** Who joined, newest first; `more` when others joined before them. */
export type JoinedList = { readonly joined: readonly Joined[]; readonly more: boolean };

export type MemberPage = { readonly members: readonly CommunityMember[]; readonly cursor?: string };

/** The first thousand communities a member is in; `more` when they are in others too, or one could not be checked now. */
export type MemberCommunities = { readonly communities: readonly MemberCommunity[]; readonly more: boolean };

/**
 * The member's own dealings with groups on unset's group host, each call signed as them by their PDS. The host is the
 * authority on who is in a group and what they may do, not on what anyone is called, so people come as DIDs; unset
 * keeps no copy. Undefined when no group host is configured.
 */
export type MembershipPort =
  | {
      readonly communitiesOf: (member: Did) => Promise<MemberResult<MemberCommunities>>;
      readonly standing: (member: Did, group: Did) => Promise<MemberResult<Standing>>;
      /** `message` goes with a request that waits on an admin: the answers to the join form's questions. */
      readonly join: (member: Did, group: Did, message?: string) => Promise<MemberResult<"member" | "pending">>;
      readonly leave: (member: Did, group: Did) => Promise<MemberResult<null>>;
      /** A page of a hundred, by their DIDs' order; `cursor` leads on to the next. */
      readonly members: (member: Did, group: Did, cursor?: string) => Promise<MemberResult<MemberPage>>;
      /** When each member joined, from the membership records in the members space, read as the member: the newest five thousand. */
      readonly joined: (member: Did, group: Did) => Promise<MemberResult<JoinedList>>;
      /** Lets `requester` in, or turns them away: `forbidden` when the member may not admit, or nobody waits. */
      readonly answer: (member: Did, group: Did, requester: Did, admit: boolean) => Promise<MemberResult<null>>;
      /** Changes how people join, as the group: `forbidden` unless the member's roles write its config. */
      readonly setJoinPolicy: (member: Did, group: Did, joinPolicy: JoinPolicy) => Promise<MemberResult<null>>;
      /** The avatar's file CID, if it has one, and the version of the about record holding it, read as the member. */
      readonly avatar: (
        member: Did,
        group: Did,
      ) => Promise<MemberResult<{ readonly cid: string; readonly avatar?: string }>>;
      /**
       * Makes `webp` the community's avatar, uploaded as the group into its about record, or takes the avatar away
       * (null): `forbidden` unless the member's roles write its about. `cid` is the version of that record the choice
       * was made over: one changed since is `conflict`. `image_limit`: the host's upload limits.
       */
      readonly setAvatar: (
        member: Did,
        group: Did,
        webp: Uint8Array | null,
        cid: string,
      ) => Promise<MemberResult<null> | { readonly ok: false; readonly code: "image_limit" | "conflict" }>;
    }
  | undefined;

/** Which of a community's card tabs to read, and as whom: anyone reads Public, the others only the roles that read them. */
export type CommunityTab = { readonly tab: "public" } | { readonly tab: RoleTab; readonly member: Did };

/**
 * The cards on a community's tab, in page order. A tab nobody has filled yet has none. Undefined when no group host
 * is configured.
 */
export type CommunityTabsPort =
  ((group: Did, tab: CommunityTab) => Promise<MemberResult<readonly PublicCard[]>>) | undefined;

/**
 * A tab's cards for `member` to edit as the group, or `forbidden` when the group host gives them no write there.
 * Undefined when no group host is configured.
 */
export type TabStorePort =
  ((member: Did, group: Did, tab: CommunityTab["tab"]) => Promise<MemberResult<CardRepo>>) | undefined;

/**
 * A community's join form, in its Public space: anyone reads it; an admin's save writes `record` as the group, or is
 * `forbidden` when the group host gives them no write there. Undefined when no group host is configured.
 */
export type JoinFormPort =
  | {
      readonly read: (group: Did) => Promise<MemberResult<JoinForm>>;
      readonly write: (member: Did, group: Did, record: Record<string, unknown>) => Promise<MemberResult<null>>;
    }
  | undefined;
