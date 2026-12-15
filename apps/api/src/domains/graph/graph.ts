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
import { createInbox } from "./inbox.ts";
import { createPublisher } from "./publish.ts";
import { fail, type GraphPorts, type Kind, type Notice, type Outcome, type Request, type State } from "./types.ts";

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
    fetchInbox: inbox.fetchInbox,
    settleInbox: inbox.settleInbox,
    reconcile: inbox.reconcile,
    sync: inbox.sync,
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
        if (!fetched.ok) return fetched;
        const settled = await locked(publishing(graph.settleInbox))(me, fetched.value);
        return settled.ok
          ? { ok: true, value: { requests: settled.value.requests, notices: settled.value.notices } }
          : settled;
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
}

export type Graph = ReturnType<typeof createGraph>;
