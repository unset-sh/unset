// What the graph steps share: the lexicon names, the ports a caller supplies, and the outcome and record shapes.
import type { TurnFor } from "../../shared/documents/page-lease.ts";
import { sh } from "@unset-sh/lexicons";
import type { Did } from "../../shared/identity/index.ts";
import type { TakenBack } from "../../shared/notifications.ts";
import type { Audience } from "../../shared/records/audience.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";
import type { AccessEnded } from "./contracts.ts";

const lex = sh.unset.graph;
export const FOLLOW = lex.follow.$nsid;
export const FRIEND = lex.friend.$nsid;
export const FOLLOW_REQUEST = lex.followRequest.$nsid;
export const FRIEND_REQUEST = lex.friendRequest.$nsid;
export const NOTICE = lex.notice.$nsid;
/** What other apps read as well; the two above say the same for whoever has not agreed to these yet. */
export const REQUEST = sh.unset.friendship.request.$nsid;
export const RESPONSE = sh.unset.friendship.response.$nsid;
export const ANSWER = lex.answer.$nsid;
export const BLOCK = lex.block.$nsid;
export const MUTE = lex.mute.$nsid;
export const DELIVERY = lex.delivery.$nsid;
/** The most people one member picks for "People I choose". */
export const CHOSEN_LIMIT = 1000;

export const INBOX = sh.unset.space.inbox.$nsid;
export type ListSpace =
  | typeof INBOX
  | typeof sh.unset.space.followers.$nsid
  | typeof sh.unset.space.friends.$nsid
  | typeof sh.unset.space.chosen.$nsid;
/** A member's list space, which anyone can address: every one is made under the key `self`. */
export const spaceOf = (did: string, type: ListSpace) => `at:space/${did}/${type}/self`;

/**
 * What a notice about a record tells of (`tell`): the record's address and what it calls this attempt, which stays the
 * same when it is written again and differs for the next one. Undefined for a record that names none.
 */
const eventOf = (space: string, writer: Did, record: string, attempt: string | undefined): string | undefined =>
  attempt !== undefined && /^[\x21-\x7e]+$/.test(attempt) ? `${space}/${writer}/${record}#${attempt}` : undefined;
const ownSpace = (did: Did) => `at:space/${did}/${sh.unset.space.private.$nsid}/self`;
/** `from`'s friend request in `to`'s inbox. */
export const requestEvent = (to: Did, from: Did, requestId: string | undefined) =>
  eventOf(spaceOf(to, INBOX), from, `${FRIEND_REQUEST}/self`, requestId);
/** `me`'s acceptance of the friendship `requestId` with `other`. */
export const acceptanceEvent = (me: Did, other: Did, requestId: string | undefined) =>
  eventOf(ownSpace(me), me, `${FRIEND}/${other}`, requestId);
/** `me`'s follow of `other`, made at `createdAt`. */
export const followEvent = (me: Did, other: Did, createdAt: string) =>
  eventOf(ownSpace(me), me, `${FOLLOW}/${other}`, createdAt);

export type Kind = "follow" | "friend";
export type State = "none" | "pending" | "accepted";
/** What lets a viewer read an owner's audience spaces, before those spaces are asked. */
export type Access = {
  /** Whatever the records say. */
  readonly closed: ReadonlySet<Audience>;
  /** The viewer's own sides; a failure leaves the people chosen, whose list is the owner's alone. */
  readonly sides: Outcome<Readonly<Record<Kind, State>>>;
};
/** All one member keeps about another. */
export type Relationship = Readonly<Record<Kind, State>> & {
  /** Names the friendship, or the request that waits, so that ending it ends no other (./ended.ts `Name`). */
  readonly friendship?: string;
  readonly blocked: boolean;
  readonly muted: boolean;
};
/** A notice that changes the recipient's side and is never shown to them. */
export const DECLINED = "friend-declined";
/** `follow-accepted` is only read, for one an earlier version left: follows need no answer. */
export type NoticeKind = "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed";
/** Every kind of notice this version acts on. */
export const NOTICE_KINDS: readonly (NoticeKind | typeof DECLINED)[] = [
  "follow-accepted",
  "follow-ended",
  "follower-removed",
  "friend-accepted",
  "friend-ended",
  DECLINED,
];
/** What the other account hears about. An unfollow, an unfriend or a removal changes their side quietly. */
export const TELL_REASONS = ["new_follower", "friend_request", "friend_accepted"] as const;
export type TellReason = (typeof TELL_REASONS)[number];

export type Done<T> = Promise<
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: StoreFailure }
>;
export type Read =
  | { readonly ok: true; readonly value: unknown; readonly cid?: string | null }
  | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" };

/** What a read may still take, in memory and in records (libs/atproto/listing.ts); reads that share one share the bound. */
export type Allowance = { memory: number; records: number };

/** Reading spaces as the member, through their hosts. */
export type SpaceReading = {
  discoverInbox(
    did: Did,
  ): Promise<
    | { readonly ok: true; readonly space: string }
    | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "unsupported" }
  >;
  /** `unavailable` for a record, or a listing, that does not fit in `left`; without one the reader's own bound holds. */
  read(viewer: Did, space: string, repo: Did, collection: string, rkey: string, left?: Allowance): Promise<Read>;
  list(
    viewer: Did,
    space: string,
    repo: Did,
    collection: string,
    left?: Allowance,
  ): Promise<
    | {
        readonly ok: true;
        readonly records: readonly { rkey: string; value: unknown; cid?: string }[];
        /** Some are left out, as nobody can read them. */
        readonly partial?: boolean;
      }
    | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" }
  >;
  /** One page of the accounts that wrote in `space`, at most `limit` names; `cursor` asks for the ones after it. */
  writers(
    viewer: Did,
    space: string,
    limit: number,
    cursor?: string,
  ): Promise<
    | { readonly ok: true; readonly repos: readonly Did[]; readonly cursor?: string }
    | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" }
  >;
};

export type GraphPorts = {
  /** The member's own records in their private space. */
  readonly own: {
    get(did: Did, collection: string, rkey: string): Done<{ readonly value: unknown } | null>;
    /** Each of `keys` in that order, null where there is none; all of them or a failure. */
    getAll(
      did: Did,
      keys: readonly (readonly [collection: string, rkey: string])[],
    ): Done<readonly ({ readonly value: unknown } | null)[]>;
    list(did: Did, collection: string): Done<readonly { readonly rkey: string; readonly value: unknown }[]>;
    put(did: Did, collection: string, rkey: string, record: Readonly<Record<string, unknown>>): Done<unknown>;
    remove(did: Did, collection: string, rkey: string): Done<unknown>;
    /**
     * Has every write to these records refused that left under an earlier turn and has not landed. A `put` or a `remove`
     * does that too; this is for a step that may find nothing to write.
     */
    refuseLate(did: Did): Done<unknown>;
  };
  /** Records the member writes into another account's space. */
  readonly foreign: {
    /** Writes it where there is nothing. A key that is taken keeps what is there: false, and that is no failure. */
    create(
      did: Did,
      space: string,
      collection: string,
      rkey: string,
      record: Readonly<Record<string, unknown>>,
    ): Done<boolean>;
    put(
      did: Did,
      space: string,
      collection: string,
      rkey: string,
      record: Readonly<Record<string, unknown>>,
    ): Done<unknown>;
    remove(did: Did, space: string, collection: string, rkey: string): Done<unknown>;
  };
  /** The member's list spaces, with their own grant. */
  readonly members: {
    ensure(did: Did, type: ListSpace): Done<string>;
    /** `repeated`: it was sent more than once, so an earlier one may still land. */
    add(
      did: Did,
      type: Exclude<ListSpace, typeof INBOX>,
      dids: readonly string[],
    ): Done<{ readonly repeated: boolean }>;
    /** `repeated` as for `add`. */
    remove(did: Did, type: ListSpace, dids: readonly string[]): Done<{ readonly repeated: boolean }>;
    /** Lists `dids` in the member's inbox with neither read nor write, so its host refuses what they write there. */
    bar(did: Did, dids: readonly string[]): Done<unknown>;
    list(did: Did, type: Exclude<ListSpace, typeof INBOX>): Done<readonly string[]>;
    /** Who `bar` listed in the member's inbox. */
    barred(did: Did): Done<readonly string[]>;
  };
  readonly serialize?: <T>(did: Did, work: () => Promise<T>, about?: TurnFor) => Promise<T>;
  /** Whether the data server of `did` is not ours, so a removal asks it in a turn of its own; without it, never. */
  readonly isElsewhere?: (did: Did) => Promise<boolean>;
  /**
   * Reading a space as the member, through its host. Each call asks the host for access anew. `visit` gives a reader that
   * asks once, for one run that reads many records; without it the run asks for each.
   */
  readonly reader: SpaceReading & { readonly visit?: () => SpaceReading };
  /**
   * The member's public repo, for the copies of their follows and friendships their preferences publish. Absent, none
   * are published.
   */
  readonly published?: {
    list(did: Did, collection: string): Done<readonly { readonly rkey: string }[]>;
    put(did: Did, collection: string, rkey: string, record: Readonly<Record<string, unknown>>): Done<unknown>;
    remove(did: Did, collection: string, rkey: string): Done<unknown>;
  };
  /** What members ended and is not finished; everything here holds to it before the records do. */
  readonly ended: AccessEnded;
  /** Whether the account has a profile, so it is a member's. `unknown`: nobody could say now, which is never a no. */
  readonly hasProfile: (did: Did) => Promise<"yes" | "no" | "unknown">;
  /** Whether the account signed in here or has chat, whatever became of its profile: records of unset's may be theirs. */
  readonly knownHere: (did: Did) => Promise<boolean>;
  /**
   * Whether the host of `did`'s account serves it. While it does not, nobody is let in to what is theirs, nothing of
   * theirs is sent or published, and what takes away goes on; the rest is done in the visit their return asks for.
   */
  readonly active: (did: Did) => Promise<boolean>;
  /**
   * Tells `to` in unset's own notification list that `about` did something they should see (a request, an answer, an
   * ending). Only a pointer: the inbox stays the record. Rejects when it could not be told now. `event` names what
   * happened, so `to` is told of it once, however often this is called.
   */
  readonly tell: (to: Did, reason: TellReason, about: Did, event?: string) => Promise<void>;
  /** Takes back what `tell` left `to` about `about`: a request withdrawn or answered, or `all` once one blocked the other. */
  readonly untell?: (to: Did, reason: TellReason, about: Did, what: TakenBack) => Promise<void>;
  /** Keeps a block (`on`) or its end on the chat side (domains/chat createChatBlocks); absent, chat has none. */
  readonly chat?: (me: Did, other: Did, on: boolean) => Promise<boolean>;
  /** Has `did` visited by the graph job now, so a delivery left in its journal is retried soon. */
  readonly pending?: (did: Did) => Promise<void>;
  /** Has `did` visited soon in case a change that starts now is cut off; what it answers takes that back. */
  readonly ahead?: Ahead;
  /** Whether friendships are also kept in the records other apps read (docs/decisions/0034); without it, never. */
  readonly portable?: boolean;
  readonly newKey: () => string;
  readonly now: () => string;
};

export type Ahead = (did: Did) => Promise<() => Promise<void>>;

/** `busy`: a turn did not come in time, so nothing was changed; for a block, that chat has yet to follow. */
export type Failure =
  StoreFailure | "busy" | "inbox_missing" | "self" | "blocked" | "requests_closed" | "chosen_full" | "already_friends";
/** The member chose something for a friendship that is another one by now. Only a page that names one is answered so. */
export const CHANGED = { ok: false, failure: "friendship_changed" } as const;
export type Changed = (typeof CHANGED)["failure"];
export type Outcome<T = undefined, F = Failure> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: F };

/** What asking came to. `friendship` names the request or the friendship that is there now, where that is known. */
export type Asked = { readonly state: State; readonly friendship?: string };

export const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
/** Whether a delivery still has something to do here. Any other only names whose inbox holds its notice (./follows.ts `notify`). */
export const isUnfinished = (delivery: unknown): boolean =>
  ["friend-accepted", "friend-ended", DECLINED].includes(String(field(delivery, "kind")));
/** Whether `delivery` is a yes to `other` that is still under way. */
export const isYesTo = (delivery: unknown, other: string): boolean =>
  field(delivery, "subject") === other && field(delivery, "kind") === "friend-accepted";
export const stateOf = (value: unknown): State =>
  field(value, "state") === "accepted" || field(value, "state") === undefined ? "accepted" : "pending";
export const fail = (failure: Failure) => ({ ok: false as const, failure });
/** What a server that was not asked comes to: the same as one that did not answer. */
export const UNREACHED = { ok: false, failure: "pds_unreachable" } as const;
export const UNREAD_NOW = { ok: false, reason: "unavailable" } as const;
/** A failure on the other account's grant: their sign-in ended or lacks the scope, which says nothing of the caller's. */
export const grantGone = (failure: Failure) => failure === "session_ended" || failure === "scope_missing";
/** The caller's answer for a step taken with the other account's grant. */
export const theirs = (failure: Failure): Failure => (grantGone(failure) ? "inbox_missing" : failure);
export const OK = { ok: true as const, value: undefined };
/** What `steps`, which do not need each other, came to once each was tried: the first failure, whatever the others did. */
export async function every(steps: readonly Promise<Outcome<unknown>>[]): Promise<Outcome> {
  const done = await Promise.all(steps.map((step) => step.catch(() => fail("failed"))));
  return done.find((each) => !each.ok) ?? OK;
}

/** `reconcile`'s answer when every writer was tried and some could not be read, so they are tried again later. */
export const UNREAD = "unread";

/** A request waiting for the member's answer. Only a friendship is asked for: a follow is made at once. */
export type Request = {
  readonly did: Did;
  readonly kind: "friend";
  readonly createdAt: string;
  /** Names exactly this request, for the answer to it (./ended.ts `shownAs`). */
  readonly request: string;
};
export type Notice = { readonly did: Did; readonly kind: NoticeKind; readonly createdAt: string };
/** Whom the member blocked and muted, by DID. */
export type Hidden = { readonly blocked: ReadonlySet<string>; readonly muted: ReadonlySet<string> };

export const SIDE = { follow: FOLLOW, friend: FRIEND } as const;

/**
 * The id of a friendship in `value`, which the other person may have written: a data server keeps any text. One of
 * other characters than these is none, so what is noted of it always fits (libs/postgres/access-ended.ts).
 */
export const idOf = (value: unknown): string | undefined => {
  const id = field(value, "requestId");
  return typeof id === "string" && /^[\x20-\x7e]{1,128}$/.test(id) ? id : undefined;
};
const DATE = /^\d{4}-\d\d-\d\dT[\d:.]{5,24}(?:Z|[+-]\d\d:\d\d)$/;
/** `at`, a date somebody else wrote, as the member's own record takes it: `now` when it is later, or is none. */
export const datedBy = (at: string, now: string): string =>
  DATE.test(at) && Date.parse(at) <= Date.parse(now) ? at : now;
export const endingsFirst = <T extends { readonly value: unknown }>(records: readonly T[]): T[] =>
  [...records].sort(
    (a, b) => Number(field(b.value, "kind") === "friend-ended") - Number(field(a.value, "kind") === "friend-ended"),
  );
/** Whether one of the `notices` `me` was left ends the friend request `requestId`, which may still lie beside it. */
export const withdrawn = (notices: readonly { readonly value: unknown }[], me: Did, requestId: string | undefined) =>
  requestId !== undefined &&
  notices.some(
    ({ value }) =>
      field(value, "subject") === me && field(value, "kind") === "friend-ended" && sameAttempt(value, requestId),
  );
export const sameAttempt = (value: unknown, requestId: string | undefined) => idOf(value) === requestId;
export const version = (requestId: string | undefined) => (requestId === undefined ? {} : { requestId });

/**
 * What one writer may leave in one inbox read: far more than two people's requests and notices to each other come to
 * (a notice is about 300 bytes). Anyone may write there, so each has their own share and none can use up another's; a
 * writer past it is one whose host does not answer.
 */
export const writerShare = (): Allowance => ({ memory: 256 * 1024, records: 200 });
