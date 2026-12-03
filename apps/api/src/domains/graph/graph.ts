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
import type { Did } from "../identity/index.ts";
import type { StoreFailure } from "../profile/store.ts";

export const FOLLOW = "sh.unset.graph.follow";
export const FRIEND = "sh.unset.graph.friend";
export const FOLLOW_REQUEST = "sh.unset.graph.followRequest";
export const FRIEND_REQUEST = "sh.unset.graph.friendRequest";
export const NOTICE = "sh.unset.graph.notice";
export const ANSWER = "sh.unset.graph.answer";
export const BLOCK = "sh.unset.graph.block";
export const MUTE = "sh.unset.graph.mute";

export const INBOX = "sh.unset.space.inbox";
export type ListSpace = typeof INBOX | "sh.unset.space.followers" | "sh.unset.space.friends" | "sh.unset.space.chosen";
/** A member's list space, which anyone can address: every one is made under the key `self`. */
export const spaceOf = (did: string, type: ListSpace) => `at:space/${did}/${type}/self`;

export type Kind = "follow" | "friend";
export type State = "none" | "pending" | "accepted";
/** A notice that changes the recipient's side and is never shown to them. */
const DECLINED = "friend-declined";
export type NoticeKind = "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed";
export type TellReason =
  | "new_follower"
  | "follow_request"
  | "friend_request"
  | "follow_accepted"
  | "friend_accepted"
  | "follow_ended"
  | "friend_ended"
  | "follower_removed";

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
  readonly reader: {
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
  /** Whether the account uses unset, so it has an inbox a request can reach. */
  readonly isMember: (did: Did) => Promise<boolean>;
  /**
   * Tells `to` in unset's own notification list that `about` did something they should see (a request, an answer, an
   * ending). Only a pointer: the inbox stays the record. Never fails the step that sent it.
   */
  readonly tell: (to: Did, reason: TellReason, about: Did) => Promise<void>;
  /** Keeps a block (`on`) or its end on the chat side (domains/chat createChatBlocks); absent, chat has none. */
  readonly chat?: (me: Did, other: Did, on: boolean) => Promise<boolean>;
  readonly newKey: () => string;
  readonly now: () => string;
};

export type Failure = StoreFailure | "inbox_missing" | "self" | "blocked";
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

/** How many inbox writers are read at once. */
const READ_BATCH = 8;

/** `read` for each item, READ_BATCH at a time, in the items' order. */
async function inBatches<T, R>(items: readonly T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let at = 0; at < items.length; at += READ_BATCH) {
    out.push(...(await Promise.all(items.slice(at, at + READ_BATCH).map(read))));
  }
  return out;
}

export function createGraph(ports: GraphPorts) {
  const { own, foreign, members, reader, now } = ports;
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

  /** A follow, made at once on both sides unless `other` blocked the member. */
  async function follow(me: Did, other: Did): Promise<Outcome<State>> {
    if (!(await ports.isMember(other))) return fail("inbox_missing");
    const blocked = await own.get(other, BLOCK, me);
    if (!blocked.ok) return fail(theirs(blocked.failure));
    if (blocked.value !== null) return fail("blocked");
    const current = await side(me, other, "follow");
    if (!current.ok) return current;
    if (current.value === "accepted") return current;
    const admitted = await members.add(other, "sh.unset.space.followers", [me]);
    if (!admitted.ok) return fail(theirs(admitted.failure));
    // A block made while this follow was on its way removed the member before the add landed: read it again.
    const since = await own.get(other, BLOCK, me);
    if (!since.ok || since.value !== null) {
      await members.remove(other, "sh.unset.space.followers", [me]);
      return fail(since.ok ? "blocked" : theirs(since.failure));
    }
    const kept = await own.put(me, FOLLOW, other, {
      $type: FOLLOW,
      subject: other,
      state: "accepted",
      createdAt: now(),
    });
    if (!kept.ok) return fail(kept.failure);
    await tell(other, "new_follower", me);
    return { ok: true, value: "accepted" };
  }

  const notify = async (from: Did, to: Did, kind: NoticeKind) => {
    const left = await foreign.put(from, spaceOf(to, INBOX), NOTICE, ports.newKey(), {
      $type: NOTICE,
      subject: to,
      kind,
      createdAt: now(),
    });
    if (left.ok) await tell(to, kind.replaceAll("-", "_") as TellReason, from);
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
          : field(held.value.value, "state") === "accepted"
            ? "accepted"
            : "pending",
    };
  }

  return {
    side,

    /**
     * Follows `other`, or asks them to be friends. Anyone may follow anyone (Alex, 2026-12-03): the follow is made at
     * once, `other`'s followers list included, with `other`'s own grant, unless `other` blocked the member. A
     * friendship is asked for, and holds once `other` approves: the member's side waits as pending.
     */
    async ask(me: Did, other: Did, kind: Kind): Promise<Outcome<State>> {
      if (me === other) return fail("self");
      if (kind === "follow") return follow(me, other);
      // An account that never used unset has no inbox: the request would be kept but never read.
      if (!(await ports.isMember(other))) return fail("inbox_missing");
      const current = await side(me, other, kind);
      if (!current.ok) return current;
      if (current.value === "accepted") return current;
      const createdAt = now();
      const asked = await foreign.put(me, spaceOf(other, INBOX), REQUEST[kind], "self", {
        $type: REQUEST[kind],
        subject: other,
        createdAt,
      });
      // The other account has no inbox yet: it has not used unset since requests came in.
      if (!asked.ok) return fail(asked.failure === "failed" ? "inbox_missing" : asked.failure);
      const kept = await own.put(me, SIDE[kind], other, {
        $type: SIDE[kind],
        subject: other,
        state: "pending",
        createdAt,
      });
      if (!kept.ok) return fail(kept.failure);
      await tell(other, "friend_request", me);
      return { ok: true, value: "pending" };
    },

    /** Withdraws a request, or ends a follow or a friendship, telling the other account when it had accepted. */
    async end(me: Did, other: Did, kind: Kind): Promise<Outcome> {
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
        if (kind === "friend") {
          const dropped = await members.remove(me, "sh.unset.space.friends", [other]);
          if (!dropped.ok) return fail(dropped.failure);
        }
      }
      const removed = await own.remove(me, SIDE[kind], other);
      return removed.ok ? OK : fail(removed.failure);
    },

    /** Answers a request the member received: approving admits the asker to the matching space and tells them. */
    async answer(me: Did, other: Did, kind: Kind, approved: boolean): Promise<Outcome> {
      const answered = await own.put(me, ANSWER, `${kind}:${other}`, {
        $type: ANSWER,
        subject: other,
        kind,
        answer: approved ? "approved" : "denied",
        createdAt: now(),
      });
      if (!answered.ok) return fail(answered.failure);
      // A declined friend request goes back to unasked on the asker's side, with no notification: the button simply
      // resets. The asker's side may stay "requested" if the notice cannot be left; the answer above already holds.
      if (!approved) {
        if (kind === "friend") {
          await foreign.put(me, spaceOf(other, INBOX), NOTICE, ports.newKey(), {
            $type: NOTICE,
            subject: other,
            kind: DECLINED,
            createdAt: now(),
          });
        }
        return OK;
      }
      if (kind === "friend") {
        const mine = await own.put(me, FRIEND, other, {
          $type: FRIEND,
          subject: other,
          state: "accepted",
          createdAt: now(),
        });
        if (!mine.ok) return fail(mine.failure);
      }
      const admitted = await members.add(
        me,
        kind === "follow" ? "sh.unset.space.followers" : "sh.unset.space.friends",
        [other],
      );
      if (!admitted.ok) return fail(admitted.failure);
      const told = await notify(me, other, kind === "follow" ? "follow-accepted" : "friend-accepted");
      return told.ok ? OK : fail(told.failure);
    },

    /** Stops `other` following the member, and tells them. */
    async removeFollower(me: Did, other: Did): Promise<Outcome> {
      const dropped = await members.remove(me, "sh.unset.space.followers", [other]);
      if (!dropped.ok) return fail(dropped.failure);
      const told = await notify(me, other, "follower-removed");
      return told.ok ? OK : fail(told.failure);
    },

    /**
     * The member's inbox, read now: friend requests not yet answered (follow requests left by an older version are
     * approved on the way), and the notices others left, which bring the member's own records up to date.
     */
    async inbox(me: Did): Promise<Outcome<{ requests: Request[]; notices: Notice[] }>> {
      const made = await members.ensure(me, INBOX);
      if (!made.ok) return fail(made.failure);
      const space = spaceOf(me, INBOX);
      const writers = await reader.writers(me, space);
      if (!writers.ok) return fail(writers.reason === "unavailable" ? "pds_unreachable" : "failed");
      const shut = await hidden(me);
      if (!shut.ok) return shut;
      const { blocked, muted } = shut.value;
      const requests: Request[] = [];
      const notices: Notice[] = [];
      // A blocked account's records stay unread, written before the block or past a host that does not bar them.
      const open = writers.repos.filter((writer) => writer !== me && !blocked.has(writer));
      // Reads run READ_BATCH writers at a time; what they lead to (an approval, a notice applied) is written one
      // after another, since each write is a commit to the member's own repo.
      const read = await inBatches(open, async (writer) => {
        const asked = await Promise.all(
          (["follow", "friend"] as const).map(async (kind) => {
            const request = await reader.read(me, space, writer, REQUEST[kind], "self");
            const createdAt = request.ok ? field(request.value, "createdAt") : undefined;
            if (!request.ok || typeof createdAt !== "string" || field(request.value, "subject") !== me) return null;
            const answered = await own.get(me, ANSWER, `${kind}:${writer}`);
            const at = answered.ok && answered.value !== null ? field(answered.value.value, "createdAt") : undefined;
            return typeof at === "string" && at >= createdAt ? null : { kind, createdAt };
          }),
        );
        const left = await reader.list(me, space, writer, NOTICE);
        return { writer, asked, left: left.ok ? left.records : [] };
      });
      for (const { writer, asked, left } of read) {
        for (const request of asked) {
          if (request === null) continue;
          if (request.kind === "follow") {
            await this.answer(me, writer, "follow", true);
            continue;
          }
          if (!muted.has(writer)) requests.push({ did: writer, kind: request.kind, createdAt: request.createdAt });
        }
        for (const record of left) {
          const kind = field(record.value, "kind");
          const createdAt = field(record.value, "createdAt");
          if (field(record.value, "subject") !== me || typeof createdAt !== "string") continue;
          if (!(await apply(me, writer, kind, createdAt)) || muted.has(writer) || kind === DECLINED) continue;
          notices.push({ did: writer, kind: kind as NoticeKind, createdAt });
        }
      }
      requests.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      notices.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return { ok: true, value: { requests, notices } };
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
      const left = await reader.list(me, spaceOf(me, INBOX), other, NOTICE);
      if (!left.ok) return left.reason === "unavailable" ? fail("pds_unreachable") : OK;
      for (const record of left.records) {
        const createdAt = field(record.value, "createdAt");
        if (field(record.value, "subject") === me && typeof createdAt === "string") {
          await apply(me, other, field(record.value, "kind"), createdAt);
        }
      }
      return OK;
    },

    /** Lifts a block: lets `other` write to the inbox again. Nothing the block ended comes back. */
    async unblock(me: Did, other: Did): Promise<Outcome> {
      const opened = await members.remove(me, INBOX, [other]);
      if (!opened.ok) return fail(opened.failure);
      const removed = await own.remove(me, BLOCK, other);
      if (!removed.ok) return fail(removed.failure);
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

    /** Replaces the people the member picked: adds the new ones, removes the others. */
    async choose(me: Did, dids: readonly Did[]): Promise<Outcome<readonly string[]>> {
      const held = await members.list(me, "sh.unset.space.chosen");
      if (!held.ok) return fail(held.failure);
      const wanted = new Set<string>(dids.filter((did) => did !== me));
      const added = await members.add(
        me,
        "sh.unset.space.chosen",
        [...wanted].filter((did) => !held.value.includes(did)),
      );
      if (!added.ok) return fail(added.failure);
      const removed = await members.remove(
        me,
        "sh.unset.space.chosen",
        held.value.filter((did) => !wanted.has(did)),
      );
      return removed.ok ? { ok: true, value: [...wanted] } : fail(removed.failure);
    },
  };

  /** Whom the member blocked and muted. shortcut: the first 100 of each (own.list); page once someone blocks more. */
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
  async function apply(me: Did, from: Did, kind: unknown, at: string): Promise<boolean> {
    const since = async (collection: string, rkey: string) => {
      const held = await own.get(me, collection, rkey);
      if (!held.ok || held.value === null) return undefined;
      const created = field(held.value.value, "createdAt");
      return typeof created === "string" && created <= at ? held.value.value : undefined;
    };
    switch (kind) {
      case "follow-accepted": {
        const held = { value: await since(FOLLOW, from) };
        if (held.value === undefined) return false;
        if (stateOf(held.value) !== "accepted") {
          await own.put(me, FOLLOW, from, { $type: FOLLOW, subject: from, state: "accepted", createdAt: now() });
        }
        return true;
      }
      case "friend-accepted": {
        const held = await since(FRIEND, from);
        if (held === undefined) return false;
        if (field(held, "state") !== "accepted") {
          await own.put(me, FRIEND, from, { $type: FRIEND, subject: from, state: "accepted", createdAt: now() });
        }
        await members.add(me, "sh.unset.space.friends", [from]);
        return true;
      }
      case DECLINED: {
        const held = await since(FRIEND, from);
        if (held === undefined || field(held, "state") !== "pending") return false;
        await own.remove(me, FRIEND, from);
        return true;
      }
      case "friend-ended":
        if ((await since(FRIEND, from)) === undefined) return false;
        await own.remove(me, FRIEND, from);
        await members.remove(me, "sh.unset.space.friends", [from]);
        return true;
      case "follower-removed":
        if ((await since(FOLLOW, from)) === undefined) return false;
        await own.remove(me, FOLLOW, from);
        return true;
      case "follow-ended":
        // The member's approval is their side of the follow.
        if ((await since(ANSWER, `follow:${from}`)) === undefined) return false;
        await members.remove(me, "sh.unset.space.followers", [from]);
        await own.remove(me, ANSWER, `follow:${from}`);
        return true;
      default:
        return false;
    }
  }
}

export type Graph = ReturnType<typeof createGraph>;
