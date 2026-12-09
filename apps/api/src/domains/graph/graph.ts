// Follows, friendships and the requests between them, kept where atproto keeps them (lexicons/sh/unset/graph/*):
// - each account's own side in its private space: `follow` and `friend` records with a state, and its `answer` to
//   each request it received;
// - a request or notice in the other account's inbox (sh.unset.space.inbox, anyone writes, only the owner reads),
//   written by the asker into its own repo there;
// - who may read a page for followers, friends or the people chosen: the member list of that space, which the space
//   host enforces.
// - blocks and mutes: `block` and `mute` records in the member's private space, keyed by the other account's DID; a
//   blocked account is also barred from the inbox (lexicons/sh/unset/graph/block.json) and ignored in chat.
// Nothing here is stored by unset: the inbox is read when the member opens it, and the notices in it bring the
// member's own records up to date then. Every step is safe to repeat, so a failure part way is finished by the next.
import { fromJson, sh } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import { PREFERENCES_COLLECTION, PREFERENCES_KEY, readPreferences } from "../profile/preferences.ts";
import type { StoreFailure } from "../profile/store.ts";

const lex = sh.unset.graph;
export const FOLLOW = lex.follow.$nsid;
export const FRIEND = lex.friend.$nsid;
export const FOLLOW_REQUEST = lex.followRequest.$nsid;
export const FRIEND_REQUEST = lex.friendRequest.$nsid;
export const NOTICE = lex.notice.$nsid;
export const ANSWER = lex.answer.$nsid;
export const BLOCK = lex.block.$nsid;
export const MUTE = lex.mute.$nsid;
export const DELIVERY = lex.delivery.$nsid;
/** The most people one member picks for "People I choose": as many as a read of the list returns. */
export const CHOSEN_LIMIT = 1000;

export const INBOX = sh.unset.space.inbox.$nsid;
export type ListSpace =
  | typeof INBOX
  | typeof sh.unset.space.followers.$nsid
  | typeof sh.unset.space.friends.$nsid
  | typeof sh.unset.space.chosen.$nsid;
/** A member's list space, which anyone can address: every one is made under the key `self`. */
export const spaceOf = (did: string, type: ListSpace) => `at:space/${did}/${type}/self`;

export type Kind = "follow" | "friend";
export type State = "none" | "pending" | "accepted";
/** A notice that changes the recipient's side and is never shown to them. */
const DECLINED = "friend-declined";
export type NoticeKind = "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed";
/** The notices the recipient hears about. An unfollow, an unfriend or a removal changes their side quietly (Alex, 2026-12-08). */
const ANNOUNCED = { "follow-accepted": "follow_accepted", "friend-accepted": "friend_accepted" } as const;
export type TellReason =
  "new_follower" | "follow_request" | "friend_request" | (typeof ANNOUNCED)[keyof typeof ANNOUNCED];

type Done<T> = Promise<
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: StoreFailure }
>;
type Read =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" };

export type GraphPorts = {
  /** The member's own records in their private space. */
  readonly own: {
    get(did: Did, collection: string, rkey: string): Done<{ readonly value: unknown } | null>;
    list(did: Did, collection: string): Done<readonly { readonly rkey: string; readonly value: unknown }[]>;
    put(did: Did, collection: string, rkey: string, record: Readonly<Record<string, unknown>>): Done<unknown>;
    remove(did: Did, collection: string, rkey: string): Done<unknown>;
  };
  /** Records the member writes into another account's space. */
  readonly foreign: {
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
    add(did: Did, type: Exclude<ListSpace, typeof INBOX>, dids: readonly string[]): Done<unknown>;
    remove(did: Did, type: ListSpace, dids: readonly string[]): Done<unknown>;
    /** Lists `dids` in the member's inbox with neither read nor write, so its host refuses what they write there. */
    bar(did: Did, dids: readonly string[]): Done<unknown>;
    list(did: Did, type: Exclude<ListSpace, typeof INBOX>): Done<readonly string[]>;
  };
  /** Reading a space as the member, through its host. */
  readonly serialize?: <T>(did: Did, work: () => Promise<T>) => Promise<T>;
  readonly reader: {
    discoverInbox(
      did: Did,
    ): Promise<
      | { readonly ok: true; readonly space: string }
      | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "unsupported" }
    >;
    read(viewer: Did, space: string, repo: Did, collection: string, rkey: string): Promise<Read>;
    list(
      viewer: Did,
      space: string,
      repo: Did,
      collection: string,
    ): Promise<
      | { readonly ok: true; readonly records: readonly { rkey: string; value: unknown }[] }
      | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" }
    >;
    writers(
      viewer: Did,
      space: string,
    ): Promise<
      | { readonly ok: true; readonly repos: readonly Did[] }
      | { readonly ok: false; readonly reason: "forbidden" | "not_found" | "unavailable" }
    >;
  };
  /**
   * The member's public repo, for the copies of their follows and friendships their preferences publish. Absent, none
   * are published.
   */
  readonly published?: {
    list(did: Did, collection: string): Done<readonly { readonly rkey: string }[]>;
    put(did: Did, collection: string, rkey: string, record: Readonly<Record<string, unknown>>): Done<unknown>;
    remove(did: Did, collection: string, rkey: string): Done<unknown>;
  };
  /** Whether the account uses unset, so it has an inbox a request can reach. */
  readonly isMember: (did: Did) => Promise<boolean>;
  /**
   * Tells `to` in unset's own notification list that `about` did something they should see (a request, an answer, an
   * ending). Only a pointer: the inbox stays the record. Never fails the step that sent it.
   */
  readonly tell: (to: Did, reason: TellReason, about: Did) => Promise<void>;
  /** Takes back the pointer `tell` left `to` for `about`'s friend request, once withdrawn or answered. Never fails that step. */
  readonly untell?: (to: Did, reason: "friend_request", about: Did) => Promise<void>;
  /** Keeps a block (`on`) or its end on the chat side (domains/chat createChatBlocks); absent, chat has none. */
  readonly chat?: (me: Did, other: Did, on: boolean) => Promise<boolean>;
  readonly newKey: () => string;
  readonly now: () => string;
};

export type Failure = StoreFailure | "inbox_missing" | "self" | "blocked" | "requests_closed" | "chosen_full";
export type Outcome<T = undefined> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: Failure };

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
const stateOf = (value: unknown): State =>
  field(value, "state") === "accepted" || field(value, "state") === undefined ? "accepted" : "pending";
const fail = (failure: Failure) => ({ ok: false as const, failure });
/** A failure on the other account's grant: their sign-in ended or lacks the scope, which says nothing of the caller's. */
const grantGone = (failure: Failure) => failure === "session_ended" || failure === "scope_missing";
/** The caller's answer for a step taken with the other account's grant. */
const theirs = (failure: Failure): Failure => (grantGone(failure) ? "inbox_missing" : failure);
const OK = { ok: true as const, value: undefined };

export type Request = { readonly did: Did; readonly kind: Kind; readonly createdAt: string };
export type Notice = { readonly did: Did; readonly kind: NoticeKind; readonly createdAt: string };
/** Whom the member blocked and muted, by DID. */
export type Hidden = { readonly blocked: ReadonlySet<string>; readonly muted: ReadonlySet<string> };

const INBOX_LEXICONS: Readonly<Record<string, { $safeParse(value: unknown): { success: boolean } }>> = {
  [FOLLOW_REQUEST]: lex.followRequest,
  [FRIEND_REQUEST]: lex.friendRequest,
  [NOTICE]: lex.notice,
};

/** Whether an inbox record keeps its lexicon. Anyone writes the inbox, so a record that does not is read as absent. */
function lexical(collection: string, value: unknown): boolean {
  const lexicon = INBOX_LEXICONS[collection];
  if (lexicon === undefined || typeof value !== "object" || value === null || Array.isArray(value)) return false;
  try {
    return lexicon.$safeParse(fromJson({ ...value, $type: collection })).success;
  } catch {
    return false;
  }
}

/** How many inbox writers are read at once. */
const READ_BATCH = 8;

/** How long one inbox read starts new batches of writers; the rest wait for the next load. */
const READ_BUDGET_MS = 15_000;

/** What `fetchInbox` read for each writer: their requests and notices. */
type Fetched = readonly {
  readonly writer: Did;
  readonly requests: Readonly<Record<"follow" | "friend", Read>>;
  readonly left: readonly { readonly rkey: string; readonly value: unknown }[];
}[];

/**
 * `read` for each item, READ_BATCH at a time, in the items' order, until `until` (a time in ms).
 * shortcut: items past the budget are skipped for this load; callers shuffle, so each load reaches a fresh few, but
 * an inbox with many slow writers needs several loads to be read whole. Keep a per-member cursor if that shows up.
 */
async function inBatches<T, R>(items: readonly T[], until: number, read: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let at = 0; at < items.length && Date.now() < until; at += READ_BATCH) {
    out.push(...(await Promise.all(items.slice(at, at + READ_BATCH).map(read))));
  }
  return out;
}

export function createGraph(ports: GraphPorts) {
  const { own, foreign, members, now } = ports;
  const reader: GraphPorts["reader"] = {
    ...ports.reader,
    async read(viewer, space, repo, collection, rkey) {
      const read = await ports.reader.read(viewer, space, repo, collection, rkey);
      return !read.ok || lexical(collection, read.value) ? read : { ok: false, reason: "not_found" };
    },
    async list(viewer, space, repo, collection) {
      const listed = await ports.reader.list(viewer, space, repo, collection);
      return listed.ok
        ? { ok: true, records: listed.records.filter((record) => lexical(collection, record.value)) }
        : listed;
    },
  };
  const REQUEST = { follow: FOLLOW_REQUEST, friend: FRIEND_REQUEST } as const;
  const SIDE = { follow: FOLLOW, friend: FRIEND } as const;

  /**
   * A pointer in `to`'s notification list, unless `to` blocked or muted `about`: what the inbox hides is never
   * announced. A block or mute that cannot be read sends nothing either, and never fails the step that sent it.
   */
  const tell = async (to: Did, reason: TellReason, about: Did) => {
    const [blocked, muted] = await Promise.all([own.get(to, BLOCK, about), own.get(to, MUTE, about)]);
    if (!blocked.ok || !muted.ok || blocked.value !== null || muted.value !== null) return;
    await ports.tell(to, reason, about).catch(() => undefined);
  };

  /** Whether `me`'s friendRequests preference (sh.unset.actor.preferences) lets `from` ask, read with `me`'s grant. */
  async function admits(me: Did, from: Did): Promise<Outcome<boolean>> {
    const stored = await own.get(me, PREFERENCES_COLLECTION, PREFERENCES_KEY);
    if (!stored.ok) return fail(stored.failure);
    const { friendRequests } = readPreferences(stored.value?.value ?? null);
    if (friendRequests !== "followers") return { ok: true, value: friendRequests === "anyone" };
    const followers = await members.list(me, "sh.unset.space.followers");
    return followers.ok ? { ok: true, value: followers.value.includes(from) } : fail(followers.failure);
  }

  /**
   * A follow, made at once on both sides. When `other` blocked the member only the member's side is made, so the
   * block is never revealed; `unblock` adds them to the followers then.
   */
  async function follow(me: Did, other: Did): Promise<Outcome<State>> {
    if (!(await ports.isMember(other))) return fail("inbox_missing");
    const [blocked, current] = await Promise.all([own.get(other, BLOCK, me), side(me, other, "follow")]);
    if (!blocked.ok) return fail(theirs(blocked.failure));
    if (!current.ok) return current;
    if (current.value === "accepted") return current;
    if (blocked.value === null) {
      const admitted = await members.add(other, "sh.unset.space.followers", [me]);
      if (!admitted.ok) return fail(theirs(admitted.failure));
      // A block made while this follow was on its way removed the member before the add landed: read it again.
      const since = await own.get(other, BLOCK, me);
      if (!since.ok || since.value !== null) await members.remove(other, "sh.unset.space.followers", [me]);
      if (!since.ok) return fail(theirs(since.failure));
    }
    const kept = await own.put(me, FOLLOW, other, {
      $type: FOLLOW,
      subject: other,
      state: "accepted",
      createdAt: now(),
    });
    if (!kept.ok) return fail(kept.failure);
    // The follow is made; the notification is best-effort and must not delay the answer.
    void tell(other, "new_follower", me).catch(() => undefined);
    return { ok: true, value: "accepted" };
  }

  const notify = async (from: Did, to: Did, kind: NoticeKind) => {
    const left = await foreign.put(from, spaceOf(to, INBOX), NOTICE, ports.newKey(), {
      $type: NOTICE,
      subject: to,
      kind,
      createdAt: now(),
    });
    if (left.ok && (kind === "follow-accepted" || kind === "friend-accepted")) await tell(to, ANNOUNCED[kind], from);
    return left;
  };

  /** The member's side of a relationship with `other`. */
  async function side(me: Did, other: Did, kind: Kind): Promise<Outcome<State>> {
    const held = await own.get(me, SIDE[kind], other);
    if (!held.ok) return fail(held.failure);
    if (held.value === null) return { ok: true, value: "none" };
    return {
      ok: true,
      value:
        kind === "follow"
          ? stateOf(held.value.value)
          : field(held.value.value, "state") === "ended"
            ? "none"
            : field(held.value.value, "state") === "accepted"
              ? "accepted"
              : "pending",
    };
  }

  const idOf = (value: unknown): string | undefined => {
    const id = field(value, "requestId");
    return typeof id === "string" && id.length > 0 && id.length <= 128 ? id : undefined;
  };
  const endingsFirst = <T extends { readonly value: unknown }>(records: readonly T[]): T[] =>
    [...records].sort(
      (a, b) => Number(field(b.value, "kind") === "friend-ended") - Number(field(a.value, "kind") === "friend-ended"),
    );
  const sameAttempt = (value: unknown, requestId: string | undefined) => idOf(value) === requestId;
  const version = (requestId: string | undefined) => (requestId === undefined ? {} : { requestId });

  async function sendRequest(me: Did, other: Did, requestId: string, createdAt: string): Promise<Outcome> {
    const sent = await foreign.put(me, spaceOf(other, INBOX), FRIEND_REQUEST, "self", {
      $type: FRIEND_REQUEST,
      subject: other,
      requestId,
      createdAt,
    });
    return sent.ok ? OK : fail(sent.failure);
  }

  async function queue(
    me: Did,
    other: Did,
    kind: string,
    at: string,
    requestId?: string,
    responseTo?: string,
    peerRequestId?: string,
  ) {
    const key = ports.newKey();
    const value = {
      $type: DELIVERY,
      subject: other,
      kind,
      createdAt: at,
      ...version(requestId),
      ...(responseTo === undefined ? {} : { responseTo }),
      ...(peerRequestId === undefined ? {} : { peerRequestId }),
    };
    const kept = await own.put(me, DELIVERY, key, value);
    return kept.ok ? { ok: true as const, key, value } : fail(kept.failure);
  }

  /** A pending local write intent stays in the owner's PDS until local effects and delivery both finish. */
  async function deliver(me: Did, key: string, value: unknown): Promise<{ local: Outcome; delivered: boolean }> {
    const other = field(value, "subject");
    const kind = field(value, "kind");
    const at = field(value, "createdAt");
    const requestId = idOf(value);
    const peerRequestId = field(value, "peerRequestId");
    const peer = typeof peerRequestId === "string" ? { peerRequestId } : {};
    if (kind !== "friend-accepted" && kind !== "friend-ended" && kind !== DECLINED)
      return { local: OK, delivered: true };
    if (
      typeof other !== "string" ||
      !other.startsWith("did:") ||
      other === me ||
      typeof at !== "string" ||
      (kind !== "friend-accepted" && kind !== "friend-ended" && kind !== DECLINED)
    ) {
      return { local: fail("failed"), delivered: false };
    }
    const did = other as Did;
    const held = await own.get(me, FRIEND, did);
    if (!held.ok) return { local: fail(held.failure), delivered: false };
    const current = held.value?.value;
    if (kind === "friend-ended") {
      const jobs = await own.list(me, DELIVERY);
      if (!jobs.ok) return { local: fail(jobs.failure), delivered: false };
      for (const job of jobs.value) {
        if (
          field(job.value, "subject") !== did ||
          field(job.value, "kind") !== "friend-accepted" ||
          !sameAttempt(job.value, requestId)
        )
          continue;
        const removed = await own.remove(me, DELIVERY, job.rkey);
        if (!removed.ok) return { local: fail(removed.failure), delivered: false };
      }
    }
    if (kind === "friend-ended" && (held.value === null || sameAttempt(current, requestId))) {
      // The tombstone makes every late acceptance inert, even if the membership write must be retried.
      const ended = await own.put(me, FRIEND, did, {
        $type: FRIEND,
        subject: did,
        state: "ended",
        createdAt: at,
        ...version(requestId),
      });
      if (!ended.ok) return { local: fail(ended.failure), delivered: false };
      const dropped = await members.remove(me, "sh.unset.space.friends", [did]);
      if (!dropped.ok) return { local: fail(dropped.failure), delivered: false };
    }
    if (kind === "friend-accepted" || kind === DECLINED) {
      const responseTo = field(value, "responseTo");
      const answered = await own.put(me, ANSWER, `friend:${did}`, {
        $type: ANSWER,
        subject: did,
        kind: "friend",
        answer: kind === DECLINED ? "denied" : "approved",
        createdAt: at,
        ...version(typeof responseTo === "string" ? responseTo : requestId),
      });
      if (!answered.ok) return { local: fail(answered.failure), delivered: false };
    }
    if (kind === "friend-accepted") {
      const blocked = await own.get(me, BLOCK, did);
      if (!blocked.ok) return { local: fail(blocked.failure), delivered: false };
      if (
        blocked.value !== null ||
        (field(current, "state") === "ended" && sameAttempt(current, requestId)) ||
        (held.value !== null && !sameAttempt(current, requestId) && field(current, "state") === "accepted")
      ) {
        const removed = await own.remove(me, DELIVERY, key);
        return { local: removed.ok ? OK : fail(removed.failure), delivered: false };
      }
      if (held.value !== null && !sameAttempt(current, requestId)) {
        const incoming = await reader.read(me, spaceOf(me, INBOX), did, FRIEND_REQUEST, "self");
        if (!incoming.ok) return { local: fail("pds_unreachable"), delivered: false };
        const candidate =
          field(current, "state") === "ended"
            ? field(incoming.value, "subject") === me
              ? idOf(incoming.value)
              : undefined
            : await canonicalPending(me, did, current);
        if (candidate !== requestId) {
          const removed = await own.remove(me, DELIVERY, key);
          return { local: removed.ok ? OK : fail(removed.failure), delivered: false };
        }
      }
      const accepted = await own.put(me, FRIEND, did, {
        $type: FRIEND,
        subject: did,
        state: "accepted",
        createdAt: at,
        ...version(requestId),
        ...peer,
      });
      if (!accepted.ok) return { local: fail(accepted.failure), delivered: false };
      const admitted = await members.add(me, "sh.unset.space.friends", [did]);
      if (!admitted.ok) return { local: fail(admitted.failure), delivered: false };
    }
    const sent = await foreign.put(me, spaceOf(did, INBOX), NOTICE, key, {
      $type: NOTICE,
      subject: did,
      kind,
      createdAt: at,
      ...version(requestId),
      ...peer,
    });
    if (!sent.ok) return { local: OK, delivered: false };
    if (kind === "friend-ended" && sameAttempt(current, requestId)) {
      const withdrawn = await foreign.remove(me, spaceOf(did, INBOX), FRIEND_REQUEST, "self");
      if (!withdrawn.ok && withdrawn.failure !== "failed") return { local: OK, delivered: false };
    }
    const removed = await own.remove(me, DELIVERY, key);
    if (!removed.ok) return { local: fail(removed.failure), delivered: false };
    if (kind === "friend-accepted") await tell(did, ANNOUNCED[kind], me);
    return { local: OK, delivered: true };
  }

  async function endFriend(me: Did, other: Did): Promise<Outcome> {
    if (me === other) return fail("self");
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    const jobs = await own.list(me, DELIVERY);
    if (!jobs.ok) return fail(jobs.failure);
    const accepting = jobs.value.find(
      (record) => field(record.value, "subject") === other && field(record.value, "kind") === "friend-accepted",
    );
    if (held.value === null && !accepting) return OK;
    const current = held.value?.value ?? accepting?.value;
    const requestId = idOf(current);
    const existing = jobs.value.find(
      (record) =>
        field(record.value, "subject") === other &&
        field(record.value, "kind") === "friend-ended" &&
        sameAttempt(record.value, requestId),
    );
    if (existing) return (await deliver(me, existing.rkey, existing.value)).local;
    if (field(current, "state") === "ended") return OK;
    const job = await queue(
      me,
      other,
      "friend-ended",
      now(),
      requestId,
      undefined,
      typeof field(current, "peerRequestId") === "string" ? String(field(current, "peerRequestId")) : requestId,
    );
    if (!job.ok) return job;
    return (await deliver(me, job.key, job.value)).local;
  }

  /** Crossing requests choose the same attempt only after explicit acceptance, regardless of delivery order. */
  async function canonicalPending(me: Did, other: Did, current: unknown): Promise<string | undefined> {
    const mine = idOf(current);
    const incoming = await reader.read(me, spaceOf(me, INBOX), other, FRIEND_REQUEST, "self");
    if (!incoming.ok || field(incoming.value, "subject") !== me) return mine;
    const theirs = idOf(incoming.value);
    const answered = await own.get(me, ANSWER, `friend:${other}`);
    if (!answered.ok) return mine;
    if (
      answered.value !== null &&
      sameAttempt(answered.value.value, theirs) &&
      String(field(answered.value.value, "createdAt")) < String(field(current, "createdAt"))
    )
      return mine;
    return mine !== undefined && theirs !== undefined ? [mine, theirs].sort()[0] : mine;
  }

  async function answerFriend(me: Did, other: Did, approved: boolean): Promise<Outcome> {
    if (me === other) return fail("self");
    const blocked = await own.get(me, BLOCK, other);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value !== null) return fail("blocked");
    const synced = await graph.sync(me, other);
    if (!synced.ok) return synced;
    const incoming = await reader.read(me, spaceOf(me, INBOX), other, FRIEND_REQUEST, "self");
    if (!incoming.ok) return fail(incoming.reason === "unavailable" ? "pds_unreachable" : "failed");
    const at = field(incoming.value, "createdAt");
    if (field(incoming.value, "subject") !== me || typeof at !== "string") return fail("failed");
    const incomingId = idOf(incoming.value);
    const held = await own.get(me, FRIEND, other);
    if (!held.ok) return fail(held.failure);
    const current = held.value?.value;
    if (field(current, "state") === "ended" && sameAttempt(current, incomingId)) return fail("failed");
    const prior = await own.get(me, ANSWER, `friend:${other}`);
    if (!prior.ok) return fail(prior.failure);
    const priorValue = prior.value?.value;
    const already =
      prior.value !== null &&
      sameAttempt(priorValue, incomingId) &&
      (incomingId !== undefined ||
        (typeof field(priorValue, "createdAt") === "string" && String(field(priorValue, "createdAt")) >= at));
    if (already && field(priorValue, "answer") !== (approved ? "approved" : "denied")) return fail("failed");
    const requestId =
      field(current, "state") === "pending" && incomingId !== undefined && idOf(current) !== undefined
        ? [incomingId, idOf(current) as string].sort()[0]
        : field(current, "state") === "accepted"
          ? idOf(current)
          : incomingId;
    const kind = approved ? "friend-accepted" : DECLINED;
    const jobs = await own.list(me, DELIVERY);
    if (!jobs.ok) return fail(jobs.failure);
    const existing = jobs.value.find(
      (record) =>
        field(record.value, "subject") === other &&
        field(record.value, "kind") === kind &&
        sameAttempt(record.value, approved ? requestId : incomingId),
    );
    if (existing) return (await deliver(me, existing.rkey, existing.value)).local;
    if (already) return OK;
    // Journal the user's decision before any access or notification writes; the worker can finish it after a crash.
    const createdAt = now();
    const job = await queue(me, other, kind, createdAt, approved ? requestId : incomingId, incomingId, incomingId);
    if (!job.ok) return job;
    const answered = await own.put(me, ANSWER, `friend:${other}`, {
      $type: ANSWER,
      subject: other,
      kind: "friend",
      answer: approved ? "approved" : "denied",
      createdAt,
      ...version(incomingId),
    });
    if (!answered.ok) return fail(answered.failure);
    return (await deliver(me, job.key, job.value)).local;
  }

  async function applyFriend(
    me: Did,
    from: Did,
    kind: string,
    at: string,
    requestId?: string,
    peerRequestId?: string,
  ): Promise<Outcome<boolean>> {
    const held = await own.get(me, FRIEND, from);
    if (!held.ok) return fail(held.failure);
    if (held.value === null && kind !== "friend-ended") return { ok: true, value: false };
    const current = held.value?.value;
    const created = field(current, "createdAt");
    let matches = (held.value === null && kind === "friend-ended") || sameAttempt(current, requestId);
    if (
      !matches &&
      requestId !== undefined &&
      peerRequestId !== undefined &&
      field(current, "state") === "pending" &&
      idOf(current) === peerRequestId &&
      (kind === "friend-accepted" || kind === "friend-ended")
    )
      matches = true;
    // A peer may withdraw its original request before learning the canonical crossing identity.
    if (
      !matches &&
      kind === "friend-ended" &&
      requestId !== undefined &&
      field(current, "state") === "accepted" &&
      field(current, "peerRequestId") === requestId
    )
      matches = true;
    if (!matches || (requestId === undefined && (typeof created !== "string" || created > at))) {
      return { ok: true, value: false };
    }
    if (kind === "friend-ended" || kind === DECLINED) {
      if (kind === DECLINED && field(current, "state") !== "pending") return { ok: true, value: false };
      const ended = await own.put(me, FRIEND, from, {
        $type: FRIEND,
        subject: from,
        state: "ended",
        createdAt: at,
        ...version(idOf(current) ?? requestId),
      });
      if (!ended.ok) return fail(ended.failure);
      const dropped = await members.remove(me, "sh.unset.space.friends", [from]);
      return dropped.ok ? { ok: true, value: true } : fail(dropped.failure);
    }
    if (field(current, "state") === "ended") return { ok: true, value: false };
    const blocked = await own.get(me, BLOCK, from);
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value !== null) return { ok: true, value: false };
    const accepted = await own.put(me, FRIEND, from, {
      $type: FRIEND,
      subject: from,
      state: "accepted",
      createdAt: at,
      ...version(requestId),
      ...(typeof field(current, "peerRequestId") === "string"
        ? { peerRequestId: field(current, "peerRequestId") }
        : {}),
    });
    if (!accepted.ok) return fail(accepted.failure);
    const added = await members.add(me, "sh.unset.space.friends", [from]);
    return added.ok ? { ok: true, value: true } : fail(added.failure);
  }

  const graph = {
    side,

    /**
     * Follows `other`, or asks them to be friends. Anyone may follow anyone (Alex, 2026-12-03): the follow is made at
     * once, `other`'s followers list included, with `other`'s own grant, unless `other` blocked the member. A
     * friendship is asked for, and holds once `other` approves: the member's side waits as pending.
     */
    async ask(me: Did, other: Did, kind: Kind): Promise<Outcome<State>> {
      if (me === other) return fail("self");
      if (kind === "follow") return follow(me, other);
      const blocked = await own.get(me, BLOCK, other);
      if (!blocked.ok) return fail(blocked.failure);
      if (blocked.value !== null) return fail("blocked");
      // As for a follow, a request to someone who blocked the member looks sent and waits on the member's side;
      // `unblock` delivers it. With their grant gone it goes on, and their inbox hides a blocked writer anyway.
      const blockedBy = await own.get(other, BLOCK, me);
      if (!blockedBy.ok && !grantGone(blockedBy.failure)) return fail(blockedBy.failure);
      const held = await own.get(me, FRIEND, other);
      if (!held.ok) return fail(held.failure);
      const value = held.value?.value;
      if (field(value, "state") === "accepted") return { ok: true, value: "accepted" };
      if (blockedBy.ok && blockedBy.value !== null) {
        if (field(value, "state") === "pending") return { ok: true, value: "pending" };
        const kept = await own.put(me, FRIEND, other, {
          $type: FRIEND,
          subject: other,
          state: "pending",
          requestId: ports.newKey(),
          createdAt: now(),
        });
        return kept.ok ? { ok: true, value: "pending" } : fail(kept.failure);
      }
      const discovered = await reader.discoverInbox(other);
      if (!discovered.ok) return fail(discovered.reason === "unavailable" ? "pds_unreachable" : "inbox_missing");
      if (discovered.space !== spaceOf(other, INBOX)) return fail("inbox_missing");
      // Refused up front when `other`'s preference can be read; their inbox hides it anyway when it cannot.
      const open = await admits(other, me);
      if (!open.ok && !grantGone(open.failure)) return fail(open.failure);
      if (open.ok && !open.value) return fail("requests_closed");
      // The portable pending record precedes delivery. Retrying never creates a different attempt.
      if (field(value, "state") === "ended") {
        const revoked = await members.remove(me, "sh.unset.space.friends", [other]);
        if (!revoked.ok) return fail(revoked.failure);
      }
      const pending = field(value, "state") === "pending";
      const requestId = pending ? (idOf(value) ?? ports.newKey()) : ports.newKey();
      const createdAt =
        pending && typeof field(value, "createdAt") === "string" ? String(field(value, "createdAt")) : now();
      const kept = await own.put(me, FRIEND, other, {
        $type: FRIEND,
        subject: other,
        state: "pending",
        requestId,
        createdAt,
      });
      if (!kept.ok) return fail(kept.failure);
      const sent = await sendRequest(me, other, requestId, createdAt);
      if (!sent.ok) return sent;
      await tell(other, "friend_request", me);
      return { ok: true, value: "pending" };
    },

    /** Withdraws a request, or ends a follow or a friendship, telling the other account when it had accepted. */
    async end(me: Did, other: Did, kind: Kind): Promise<Outcome> {
      if (kind === "friend") {
        const was = await side(me, other, "friend");
        const ended = await endFriend(me, other);
        if (ended.ok && was.ok && was.value === "pending")
          await ports.untell?.(other, "friend_request", me).catch(() => undefined);
        return ended;
      }
      const current = await side(me, other, kind);
      if (!current.ok) return current;
      if (kind === "follow" && current.value === "accepted") {
        // Off the followers list at once, with `other`'s grant; the notice keeps any other app in step. With that grant
        // gone, the follow still ends on the member's side.
        const dropped = await members.remove(other, "sh.unset.space.followers", [me]);
        if (!dropped.ok && !grantGone(dropped.failure)) return fail(dropped.failure);
      }
      const withdrawn = await foreign.remove(me, spaceOf(other, INBOX), REQUEST[kind], "self");
      if (!withdrawn.ok && withdrawn.failure !== "failed") return fail(withdrawn.failure);
      if (current.value === "accepted") {
        const told = await notify(me, other, kind === "follow" ? "follow-ended" : "friend-ended");
        if (!told.ok) return fail(told.failure);
      }
      const removed = await own.remove(me, SIDE[kind], other);
      return removed.ok ? OK : fail(removed.failure);
    },

    /** Answers a request the member received: approving admits the asker to the matching space and tells them. */
    async answer(me: Did, other: Did, kind: Kind, approved: boolean): Promise<Outcome> {
      if (kind === "friend") {
        const answered = await answerFriend(me, other, approved);
        // The request is no longer waiting, so its pointer goes too; a new request from them is announced again.
        if (answered.ok) await ports.untell?.(me, "friend_request", other).catch(() => undefined);
        return answered;
      }
      const answered = await own.put(me, ANSWER, `${kind}:${other}`, {
        $type: ANSWER,
        subject: other,
        kind,
        answer: approved ? "approved" : "denied",
        createdAt: now(),
      });
      if (!answered.ok) return fail(answered.failure);
      if (!approved) return OK;
      const admitted = await members.add(me, "sh.unset.space.followers", [other]);
      if (!admitted.ok) return fail(admitted.failure);
      const told = await notify(me, other, "follow-accepted");
      return told.ok ? OK : fail(told.failure);
    },

    /** Stops `other` following the member, and tells them. */
    async removeFollower(me: Did, other: Did): Promise<Outcome> {
      const dropped = await members.remove(me, "sh.unset.space.followers", [other]);
      if (!dropped.ok) return fail(dropped.failure);
      const told = await notify(me, other, "follower-removed");
      return told.ok ? OK : fail(told.failure);
    },

    /** The member's inbox space, made if it is not there yet. */
    async ensureInbox(me: Did): Promise<Outcome<string>> {
      const made = await members.ensure(me, INBOX);
      return made.ok ? { ok: true, value: spaceOf(me, INBOX) } : fail(made.failure);
    },

    /**
     * What each writer left in the member's inbox space: the remote half of `inbox`. It writes nothing, so a caller
     * need not hold the member's lock while it waits on other people's hosts. `lenient` (a page load) gives up on a
     * slow or failing host and starts writers in random order, so slow ones cannot keep the rest unread; without it
     * (reconcile) every writer is read and a read error fails the call.
     */
    async fetchInbox(me: Did, space: string, lenient = false): Promise<Outcome<Fetched>> {
      const writers = await reader.writers(me, space);
      if (!writers.ok) return fail(writers.reason === "unavailable" ? "pds_unreachable" : "failed");
      const shut = await hidden(me);
      if (!shut.ok) return shut;
      // A blocked account's records stay unread, written before the block or past a host that does not bar them.
      const open = writers.repos.filter((writer) => writer !== me && !shut.value.blocked.has(writer));
      if (lenient) {
        for (let i = open.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [open[i], open[j]] = [open[j] as Did, open[i] as Did];
        }
      }
      // A host that answers nothing costs that writer's notices and requests this load, not the whole inbox.
      const unreadable = { ok: false as const, reason: "unavailable" as const };
      const soft = <T>(work: Promise<T>) => (lenient ? work.catch(() => unreadable) : work);
      const until = lenient ? Date.now() + READ_BUDGET_MS : Infinity;
      const read = await inBatches(open, until, async (writer) => {
        const [follow, friend] = await Promise.all([
          soft(reader.read(me, space, writer, REQUEST.follow, "self")),
          soft(reader.read(me, space, writer, REQUEST.friend, "self")),
        ]);
        const left = await soft(reader.list(me, space, writer, NOTICE));
        return { writer, requests: { follow, friend }, left: left.ok ? left.records : [] };
      });
      return { ok: true, value: read };
    },

    /**
     * The member's inbox, from what `fetchInbox` read: friend requests not yet answered (follow requests left by an
     * older version are approved on the way), and the notices others left, which bring the member's own records up to
     * date. Everything here is the member's own records, so it runs under their lock.
     */
    async settleInbox(me: Did, fetched: Fetched): Promise<Outcome<{ requests: Request[]; notices: Notice[] }>> {
      const shut = await hidden(me);
      if (!shut.ok) return shut;
      const { blocked, muted } = shut.value;
      const prefs = await own.get(me, PREFERENCES_COLLECTION, PREFERENCES_KEY);
      if (!prefs.ok) return fail(prefs.failure);
      const { friendRequests } = readPreferences(prefs.value?.value ?? null);
      const followers = friendRequests === "followers" ? await members.list(me, "sh.unset.space.followers") : undefined;
      if (followers !== undefined && !followers.ok) return fail(followers.failure);
      // Requests the member's friendRequests preference shuts out stay unread, wherever they were written from.
      const admitted = (writer: Did) =>
        friendRequests === "anyone" || (followers?.ok === true && followers.value.includes(writer));
      const requests: Request[] = [];
      const notices: Notice[] = [];
      // What they lead to (an approval, a notice applied) is written one after another, since each write is a commit
      // to the member's own repo.
      for (const { writer, requests: sent, left } of fetched) {
        if (blocked.has(writer)) continue;
        const asked = await Promise.all(
          (["follow", "friend"] as const).map(async (kind) => {
            const request = sent[kind];
            const createdAt = request.ok ? field(request.value, "createdAt") : undefined;
            if (!request.ok || typeof createdAt !== "string" || field(request.value, "subject") !== me) return null;
            const answered = await own.get(me, ANSWER, `${kind}:${writer}`);
            const at = answered.ok && answered.value !== null ? field(answered.value.value, "createdAt") : undefined;
            const requestId = idOf(request.value);
            const answeredId = answered.ok && answered.value !== null ? idOf(answered.value.value) : undefined;
            const handled =
              requestId === undefined
                ? answeredId === undefined && typeof at === "string" && at >= createdAt
                : requestId === answeredId;
            return handled ? null : { kind, createdAt, requestId };
          }),
        );
        for (const record of endingsFirst(left)) {
          const kind = field(record.value, "kind");
          const createdAt = field(record.value, "createdAt");
          if (field(record.value, "subject") !== me || typeof createdAt !== "string") continue;
          const applied = await apply(
            me,
            writer,
            kind,
            createdAt,
            idOf(record.value),
            typeof field(record.value, "peerRequestId") === "string"
              ? String(field(record.value, "peerRequestId"))
              : undefined,
          );
          if (!applied.ok) return applied;
          if (!applied.value || muted.has(writer) || kind === DECLINED) continue;
          notices.push({ did: writer, kind: kind as NoticeKind, createdAt });
        }
        for (const request of asked) {
          if (request === null) continue;
          if (request.kind === "follow") {
            await graph.answer(me, writer, "follow", true);
            continue;
          }
          const held = await own.get(me, FRIEND, writer);
          if (!held.ok) return fail(held.failure);
          if (
            held.value !== null &&
            field(held.value.value, "state") === "ended" &&
            sameAttempt(held.value.value, request.requestId)
          )
            continue;
          if (!muted.has(writer) && admitted(writer))
            requests.push({ did: writer, kind: request.kind, createdAt: request.createdAt });
        }
      }
      requests.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      notices.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return { ok: true, value: { requests, notices } };
    },

    /** The member's inbox, read now (a caller that already holds the lock). */
    async inbox(me: Did): Promise<Outcome<{ requests: Request[]; notices: Notice[] }>> {
      const space = await graph.ensureInbox(me);
      if (!space.ok) return space;
      const fetched = await graph.fetchInbox(me, space.value);
      return fetched.ok ? graph.settleInbox(me, fetched.value) : fetched;
    },

    /**
     * Retry portable deliveries and consume inbox updates; used by the standalone worker too. Its value says what the
     * visit saw when nothing moved: unanswered requests, notices and requests still waiting on the other side. Null when
     * a delivery went out, so the next visit should come soon.
     */
    async reconcile(me: Did): Promise<Outcome<string | null>> {
      const deliveries = await own.list(me, DELIVERY);
      if (!deliveries.ok) return fail(deliveries.failure);
      let pending = false;
      for (const record of endingsFirst(deliveries.value)) {
        const held = await own.get(me, DELIVERY, record.rkey);
        if (!held.ok) return fail(held.failure);
        if (held.value === null) continue;
        const sent = await deliver(me, record.rkey, held.value.value);
        if (!sent.delivered) pending = true;
        if (!sent.local.ok) return sent.local;
      }
      const friends = await own.list(me, FRIEND);
      if (!friends.ok) return fail(friends.failure);
      const waiting: string[] = [];
      for (const record of friends.value) {
        if (field(record.value, "state") !== "pending") continue;
        const id = idOf(record.value);
        const at = field(record.value, "createdAt");
        if (id !== undefined && typeof at === "string") {
          waiting.push(`${record.rkey}:${id}`);
          const sent = await sendRequest(me, record.rkey as Did, id, at);
          if (!sent.ok && grantGone(sent.failure)) return sent;
          if (!sent.ok) pending = true;
        }
      }
      const inbox = await graph.inbox(me);
      if (!inbox.ok) return inbox;
      if (pending) return fail("pds_unreachable");
      if (deliveries.value.length > 0) return { ok: true, value: null };
      const seen = [...inbox.value.requests, ...inbox.value.notices].map(
        (item) => `${item.did}:${item.kind}:${item.createdAt}`,
      );
      return { ok: true, value: JSON.stringify([waiting, seen]) };
    },

    hidden,

    /** Whether the member blocked and muted `other`. */
    async safety(me: Did, other: Did): Promise<Outcome<{ blocked: boolean; muted: boolean }>> {
      const [blocked, muted] = await Promise.all([own.get(me, BLOCK, other), own.get(me, MUTE, other)]);
      if (!blocked.ok) return fail(blocked.failure);
      if (!muted.ok) return fail(muted.failure);
      return { ok: true, value: { blocked: blocked.value !== null, muted: muted.value !== null } };
    },

    /**
     * Blocks `other`: keeps the block in the member's private space, bars them from the inbox, takes them out of the
     * member's followers, friends and people chosen, and ends the member's follow and friendship with them. The notices
     * that tell them are best effort: an account that blocked the member first refuses them, and has ended its side.
     */
    async block(me: Did, other: Did): Promise<Outcome> {
      if (me === other) return fail("self");
      const kept = await own.put(me, BLOCK, other, { $type: BLOCK, subject: other, createdAt: now() });
      if (!kept.ok) return fail(kept.failure);
      const barred = await members.bar(me, [other]);
      if (!barred.ok) return fail(barred.failure);
      const followers = await members.list(me, "sh.unset.space.followers");
      for (const type of ["sh.unset.space.followers", "sh.unset.space.friends", "sh.unset.space.chosen"] as const) {
        const dropped = await members.remove(me, type, [other]);
        if (!dropped.ok) return fail(dropped.failure);
      }
      // Only a follower is told: anyone else would learn of the block from a notice about nothing.
      if (followers.ok && followers.value.includes(other)) await notify(me, other, "follower-removed");
      for (const kind of ["follow", "friend"] as const) {
        if (kind === "friend") {
          const ended = await endFriend(me, other);
          if (!ended.ok) return ended;
          continue;
        }
        const current = await side(me, other, kind);
        if (!current.ok) return current;
        if (current.value === "none") continue;
        await foreign.remove(me, spaceOf(other, INBOX), REQUEST[kind], "self");
        // Off their followers list as `end` does; their grant may be gone, and the block bars the member anyway.
        if (kind === "follow" && current.value === "accepted")
          await members.remove(other, "sh.unset.space.followers", [me]);
        if (current.value === "accepted") await notify(me, other, kind === "follow" ? "follow-ended" : "friend-ended");
        const removed = await own.remove(me, SIDE[kind], other);
        if (!removed.ok) return fail(removed.failure);
      }
      // Last, so a chat outage leaves only the chat side missing, which the blocker's next chat ticket adds.
      return (await ports.chat?.(me, other, true)) === false ? fail("failed") : OK;
    },

    /**
     * Brings the member's side with `other` up to date from the notices `other` left in the member's inbox, without
     * reading the rest of it: a profile shows the follow accepted, or ended, as soon as it is.
     */
    async sync(me: Did, other: Did): Promise<Outcome> {
      const blocked = await own.get(me, BLOCK, other);
      if (!blocked.ok) return fail(blocked.failure);
      if (blocked.value !== null) return OK;
      const left = await reader.list(me, spaceOf(me, INBOX), other, NOTICE);
      if (!left.ok) return left.reason === "unavailable" ? fail("pds_unreachable") : OK;
      for (const record of endingsFirst(left.records)) {
        const createdAt = field(record.value, "createdAt");
        if (field(record.value, "subject") === me && typeof createdAt === "string") {
          const applied = await apply(
            me,
            other,
            field(record.value, "kind"),
            createdAt,
            idOf(record.value),
            typeof field(record.value, "peerRequestId") === "string"
              ? String(field(record.value, "peerRequestId"))
              : undefined,
          );
          if (!applied.ok) return applied;
        }
      }
      return OK;
    },

    /**
     * Lifts a block: lets `other` write to the inbox again. Nothing the block ended comes back, but a follow or friend
     * request `other` made while blocked goes through now, read with their grant; with it gone they stay as they were.
     */
    async unblock(me: Did, other: Did): Promise<Outcome> {
      const opened = await members.remove(me, INBOX, [other]);
      if (!opened.ok) return fail(opened.failure);
      const removed = await own.remove(me, BLOCK, other);
      if (!removed.ok) return fail(removed.failure);
      const [follows, asked] = await Promise.all([own.get(other, FOLLOW, me), own.get(other, FRIEND, me)]);
      if (follows.ok && follows.value !== null && stateOf(follows.value.value) === "accepted") {
        const added = await members.add(me, "sh.unset.space.followers", [other]);
        if (!added.ok) return fail(added.failure);
        await tell(me, "new_follower", other);
      }
      const request = asked.ok ? asked.value?.value : undefined;
      const requestId = idOf(request);
      const createdAt = field(request, "createdAt");
      if (field(request, "state") === "pending" && requestId !== undefined && typeof createdAt === "string") {
        const sent = await sendRequest(other, me, requestId, createdAt);
        if (sent.ok) await tell(me, "friend_request", other);
      }
      return (await ports.chat?.(me, other, false)) === false ? fail("failed") : OK;
    },

    /** Mutes `other` (`on`) or unmutes them: only what unset shows the member changes. */
    async mute(me: Did, other: Did, on: boolean): Promise<Outcome> {
      if (me === other) return fail("self");
      const done = on
        ? await own.put(me, MUTE, other, { $type: MUTE, subject: other, createdAt: now() })
        : await own.remove(me, MUTE, other);
      return done.ok ? OK : fail(done.failure);
    },

    /** The people the member picked for their "People I choose" pages. */
    chosen: (me: Did) => members.list(me, "sh.unset.space.chosen"),

    /**
     * Adds `other` to the people the member picked (`on`), or takes them off. Never the member themself, nor someone
     * they blocked, and at most CHOSEN_LIMIT people; adding someone already there changes nothing.
     */
    async choose(me: Did, other: Did, on: boolean): Promise<Outcome> {
      if (me === other) return fail("self");
      if (!on) {
        const removed = await members.remove(me, "sh.unset.space.chosen", [other]);
        return removed.ok ? OK : fail(removed.failure);
      }
      const blocked = await own.get(me, BLOCK, other);
      if (!blocked.ok) return fail(blocked.failure);
      if (blocked.value !== null) return fail("blocked");
      const chosen = await members.list(me, "sh.unset.space.chosen");
      if (!chosen.ok) return fail(chosen.failure);
      if (chosen.value.includes(other)) return OK;
      if (chosen.value.length >= CHOSEN_LIMIT) return fail("chosen_full");
      const added = await members.add(me, "sh.unset.space.chosen", [other]);
      return added.ok ? OK : fail(added.failure);
    },
  };

  /**
   * Brings the public copies in the member's repo in line with their private space and their publicFollows and
   * publicFriends preferences: each accepted follow or friendship as the same lexicon's record, keyed by the other
   * account's DID (lexicons/sh/unset/graph/follow.json). The private space stays the record; a copy is redone from it.
   * A list turned off is cleared only when `cleared` (its preference just changed, or a reconcile retries a clear that
   * failed), so other steps cost no reads.
   */
  async function publish(me: Did, cleared = false): Promise<Outcome> {
    const repo = ports.published;
    if (repo === undefined) return OK;
    const stored = await own.get(me, PREFERENCES_COLLECTION, PREFERENCES_KEY);
    if (!stored.ok) return fail(stored.failure);
    const preferences = readPreferences(stored.value?.value ?? null);
    for (const kind of ["follow", "friend"] as const) {
      const collection = SIDE[kind];
      const on = kind === "follow" ? preferences.publicFollows : preferences.publicFriends;
      if (!on && !cleared) continue;
      const held = on ? await own.list(me, collection) : { ok: true as const, value: [] };
      if (!held.ok) return fail(held.failure);
      const wanted = new Map(
        held.value
          .filter((record) =>
            kind === "follow" ? stateOf(record.value) === "accepted" : field(record.value, "state") === "accepted",
          )
          .map((record) => {
            const at = field(record.value, "createdAt");
            const createdAt = typeof at === "string" ? at : now();
            const copy = { $type: collection, subject: record.rkey, createdAt };
            return [record.rkey, kind === "friend" ? { ...copy, state: "accepted" } : copy] as const;
          }),
      );
      const listed = await repo.list(me, collection);
      if (!listed.ok) return fail(listed.failure);
      const present = new Set(listed.value.map((record) => record.rkey));
      for (const rkey of present) {
        if (wanted.has(rkey)) continue;
        const removed = await repo.remove(me, collection, rkey);
        if (!removed.ok) return fail(removed.failure);
      }
      for (const [rkey, record] of wanted) {
        if (present.has(rkey)) continue;
        const put = await repo.put(me, collection, rkey, record);
        if (!put.ok) return fail(put.failure);
      }
    }
    return OK;
  }

  /** `operation`, then the member's public copies brought up to date; a copy that fails is redone on the next change. */
  const publishing =
    <Args extends readonly unknown[], T>(operation: (me: Did, ...args: Args) => Promise<Outcome<T>>) =>
    async (me: Did, ...args: Args): Promise<Outcome<T>> => {
      const result = await operation(me, ...args);
      if (result.ok) await publish(me);
      return result;
    };

  // The composition root supplies a cross-replica actor lock. Internal calls use `graph`, avoiding nested locks.
  const locked =
    <Args extends readonly unknown[], T>(operation: (me: Did, ...args: Args) => Promise<Outcome<T>>) =>
    async (me: Did, ...args: Args): Promise<Outcome<T>> => {
      try {
        return ports.serialize ? await ports.serialize(me, () => operation(me, ...args)) : await operation(me, ...args);
      } catch {
        return fail("failed");
      }
    };
  return {
    side: locked(graph.side),
    ask: locked(publishing(graph.ask)),
    end: locked(publishing(graph.end)),
    answer: locked(publishing(graph.answer)),
    removeFollower: locked(publishing(graph.removeFollower)),
    /** The remote reads run outside the lock, so a slow host cannot hold up the member's block or answer. */
    async inbox(me: Did): Promise<Outcome<{ requests: Request[]; notices: Notice[] }>> {
      try {
        const space = await locked(graph.ensureInbox)(me);
        if (!space.ok) return space;
        const fetched = await graph.fetchInbox(me, space.value, true);
        return fetched.ok ? await locked(publishing(graph.settleInbox))(me, fetched.value) : fetched;
      } catch {
        return fail("failed");
      }
    },
    hidden: locked(graph.hidden),
    safety: locked(graph.safety),
    block: locked(publishing(graph.block)),
    sync: locked(graph.sync),
    unblock: locked(graph.unblock),
    mute: locked(graph.mute),
    chosen: locked(graph.chosen),
    choose: locked(graph.choose),
    reconcile: locked(async (me: Did) => {
      const result = await graph.reconcile(me);
      const published = await publish(me, true);
      return result.ok && !published.ok ? published : result;
    }),
    /** After the member changes publicFollows or publicFriends: publishes, or clears, both lists. */
    publish: locked((me: Did) => publish(me, true)),
  };

  /** Whom the member blocked and muted. The adapter reads every page or returns a failure. */
  async function hidden(me: Did): Promise<Outcome<Hidden>> {
    const [blocked, muted] = await Promise.all([own.list(me, BLOCK), own.list(me, MUTE)]);
    if (!blocked.ok) return fail(blocked.failure);
    if (!muted.ok) return fail(muted.failure);
    const dids = (records: readonly { readonly rkey: string }[]) => new Set(records.map((record) => record.rkey));
    return { ok: true, value: { blocked: dids(blocked.value), muted: dids(muted.value) } };
  }

  /**
   * Brings the member's records in line with one notice from `from`, sent at `at`. Answers whether the notice is one
   * this version knows and that matches something the member did; any other is ignored, as the lexicon says. A
   * notice older than the record it would change is history (a friendship ended, then made again) and changes nothing,
   * so reading the inbox again is safe.
   */
  async function apply(
    me: Did,
    from: Did,
    kind: unknown,
    at: string,
    requestId?: string,
    peerRequestId?: string,
  ): Promise<Outcome<boolean>> {
    if (kind === "friend-accepted" || kind === "friend-ended" || kind === DECLINED) {
      return applyFriend(me, from, kind, at, requestId, peerRequestId);
    }
    const collection = kind === "follow-ended" ? ANSWER : FOLLOW;
    const key = kind === "follow-ended" ? `follow:${from}` : from;
    const held = await own.get(me, collection, key);
    if (!held.ok) return fail(held.failure);
    const created = field(held.value?.value, "createdAt");
    if (held.value === null || typeof created !== "string" || created > at) return { ok: true, value: false };
    if (kind === "follow-accepted") {
      const put = await own.put(me, FOLLOW, from, {
        $type: FOLLOW,
        subject: from,
        state: "accepted",
        createdAt: now(),
      });
      return put.ok ? { ok: true, value: true } : fail(put.failure);
    }
    if (kind === "follower-removed") {
      const removed = await own.remove(me, FOLLOW, from);
      return removed.ok ? { ok: true, value: true } : fail(removed.failure);
    }
    if (kind === "follow-ended") {
      const dropped = await members.remove(me, "sh.unset.space.followers", [from]);
      return dropped.ok ? { ok: true, value: true } : fail(dropped.failure);
    }
    return { ok: true, value: false };
  }
}

export type Graph = ReturnType<typeof createGraph>;
