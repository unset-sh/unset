// Follows, friendships and the requests between them, kept where atproto keeps them (packages/lexicons/lexicons/sh/unset/graph/*):
// - each account's own side in its private space: `follow` and `friend` records with a state, and its `answer` to
//   each request it received;
// - a request or notice in the other account's inbox (sh.unset.space.inbox, anyone writes, only the owner reads),
//   written by the asker into its own repo there;
// - who may read a page for followers, friends or the people chosen: the member list of that space, which the space
//   host enforces;
// - blocks and mutes: `block` and `mute` records in the member's private space, keyed by the other account's DID; a
//   blocked account is also barred from the inbox (packages/lexicons/lexicons/sh/unset/graph/block.json) and ignored in chat.
// Nothing here is stored by unset: the inbox is read when the member opens it, and the notices in it bring the
// member's own records up to date then. Every step is safe to repeat, so a failure part way is finished by the next.
// This file composes the steps, each in its own file, behind the member's lock and the public copies.
import type { Did } from "../identity/index.ts";
import { createBlocks } from "./blocks.ts";
import { createChosen } from "./chosen.ts";
import { createContext } from "./context.ts";
import { createFollows } from "./follows.ts";
import { createFriendships } from "./friendships.ts";
import { createInbox, PAGE_PATIENCE_MS, SYNC_PATIENCE_MS, type Visit } from "./inbox.ts";
import { createPublisher } from "./publish.ts";
import { fail, OK, type GraphPorts, type Kind, type Notice, type Outcome, type Request, type State } from "./types.ts";

export {
  ANSWER,
  BLOCK,
  CHOSEN_LIMIT,
  FOLLOW,
  FOLLOW_REQUEST,
  FRIEND,
  FRIEND_REQUEST,
  INBOX,
  MUTE,
  NOTICE,
  spaceOf,
  UNREAD,
  type Failure,
  type GraphPorts,
} from "./types.ts";

export function createGraph(ports: GraphPorts) {
  const ctx = createContext(ports);
  const follows = createFollows(ctx);
  const friendships = createFriendships(ctx, follows);
  const blocks = createBlocks(ctx, follows, friendships);
  const inbox = createInbox(ctx, follows, friendships, blocks);
  const chosen = createChosen(ctx);
  const { publish, publishing } = createPublisher(ctx);

  const graph = {
    side: follows.side,

    /**
     * Follows `other`, or asks them to be friends. Anyone may follow anyone: the follow is made at
     * once, `other`'s followers list included, with `other`'s own grant, unless `other` blocked the member. A
     * friendship is asked for, and holds once `other` approves: the member's side waits as pending.
     */
    ask: async (me: Did, other: Did, kind: Kind): Promise<Outcome<State>> => {
      if (me === other) return fail("self");
      return kind === "follow" ? follows.follow(me, other) : friendships.ask(me, other);
    },

    /** Withdraws a request, or ends a follow or a friendship, telling the other account when it had accepted. */
    end: (me: Did, other: Did, kind: Kind): Promise<Outcome> =>
      kind === "friend" ? friendships.end(me, other) : follows.end(me, other),

    /** Answers a request the member received: approving admits the asker to the matching space and tells them. */
    answer: async (me: Did, other: Did, kind: Kind, approved: boolean): Promise<Outcome> => {
      if (kind === "follow") return follows.answer(me, other, approved);
      const answered = await friendships.answer(me, other, approved, inbox.sync);
      // The request is no longer waiting, so its pointer goes too; a new request from them is announced again.
      // The port logs its own failure.
      // ast-grep-ignore: no-silent-catch
      if (answered.ok) await ports.untell?.(me, "friend_request", other).catch(() => undefined);
      return answered;
    },

    removeFollower: follows.removeFollower,
    ensureInbox: inbox.ensureInbox,
    settleInbox: inbox.settleInbox,
    sendPending: inbox.sendPending,
    applyNotices: inbox.applyNotices,
    ...blocks,
    ...chosen,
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
  /**
   * A read of what one member's own records say now, which no lock makes truer. Others ask it about a member too, and
   * that member's server may be slow, so it holds none.
   */
  const reading =
    <Args extends readonly unknown[], T>(read: (me: Did, ...args: Args) => Promise<Outcome<T>>) =>
    (me: Did, ...args: Args): Promise<Outcome<T>> =>
      read(me, ...args).catch(() => fail("failed"));
  return {
    side: reading(graph.side),
    ask: locked(publishing(graph.ask)),
    end: locked(publishing(graph.end)),
    answer: locked(publishing(graph.answer)),
    removeFollower: locked(publishing(graph.removeFollower)),
    /**
     * One part of the inbox, from the start or after `cursor`; the `cursor` it answers asks for the next part. The
     * remote reads run outside the lock, so a slow host cannot hold up the member's block or answer.
     */
    async inbox(
      me: Did,
      cursor?: string,
    ): Promise<Outcome<{ requests: Request[]; notices: Notice[]; cursor?: string }>> {
      try {
        const space = await locked(graph.ensureInbox)(me);
        if (!space.ok) return space;
        const fetched = await inbox.fetchInbox(me, space.value, cursor, PAGE_PATIENCE_MS);
        if (!fetched.ok) return fetched;
        const settled = await locked(publishing(graph.settleInbox))(me, fetched.value);
        if (!settled.ok) return settled;
        const { requests, notices, cursor: next } = settled.value;
        return { ok: true, value: { requests, notices, ...(next === undefined ? {} : { cursor: next }) } };
      } catch {
        return fail("failed");
      }
    },
    hidden: locked(graph.hidden),
    safety: reading(graph.safety),
    block: locked(publishing(graph.block)),
    /**
     * Brings the member's side with `other` up to date from the notices `other` left them: a profile shows a follow or
     * friendship accepted, or ended, as soon as it is. As in `inbox`, the lock is free while `other`'s host is read.
     */
    sync: reading(async (me: Did, other: Did): Promise<Outcome> => {
      const left = await inbox.noticesFrom(me, other, SYNC_PATIENCE_MS);
      if (!left.ok) return left;
      return left.value.length === 0 ? OK : locked(graph.applyNotices)(me, other, left.value);
    }),
    unblock: locked(graph.unblock),
    mute: locked(graph.mute),
    chosen: locked(graph.chosen),
    choose: locked(graph.choose),
    /**
     * Retries portable deliveries, consumes inbox updates and takes blocked accounts off the member's lists; used by
     * the standalone worker too. One run takes the inbox writers it has time for and answers the `place` the next one
     * goes on from; the caller keeps it. As in `inbox`, the lock is free while other people's hosts are read.
     */
    async reconcile(me: Did, place?: string): Promise<Visit> {
      const sent = await locked(graph.sendPending)(me);
      const fetched = sent.ok ? await inbox.fetchNext(me, sent.value.space, place).catch(() => fail("failed")) : sent;
      let next = place;
      const settle = async (): Promise<Outcome<string | null>> => {
        if (!sent.ok) return sent;
        if (!fetched.ok) {
          // The host may no longer know the cursor, so a failed read starts over.
          next = undefined;
          return fetched;
        }
        const visit = await inbox.settleNext(me, sent.value, fetched.value, place);
        next = visit.place;
        return visit;
      };
      const result = await locked(async (): Promise<Outcome<string | null>> => {
        const settled = await settle();
        const published = await publish(me, true);
        return settled.ok && !published.ok ? published : settled;
      })(me);
      return next === undefined ? result : { ...result, place: next };
    },
    /** After the member changes publicFollows or publicFriends: publishes, or clears, both lists. */
    publish: locked((me: Did) => publish(me, true)),
  };
}

export type Graph = ReturnType<typeof createGraph>;
