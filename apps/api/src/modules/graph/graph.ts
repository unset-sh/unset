// Follows, friendships and the requests between them, kept where atproto keeps them (packages/lexicons/lexicons/sh/unset/graph/*):
// - each account's own side in its private space: `follow` and `friend` records with a state, and its `answer` to
//   each request it received;
// - a request or notice in the other account's inbox (sh.unset.space.inbox, anyone writes, only the owner reads),
//   written by the asker into its own repo there;
// - who may read a page for followers, friends or the people chosen: the member list of that space, which the space
//   host enforces;
// - blocks and mutes: `block` and `mute` records in the member's private space, keyed by the other account's DID; a
//   blocked account is also barred from the inbox (packages/lexicons/lexicons/sh/unset/graph/block.json) and ignored in chat.
// Unset stores none of this, only what a member ended until the records say so too (./ended.ts): the inbox is read when the member opens it, and the notices in it bring the
// member's own records up to date then. Every step is safe to repeat, so a failure part way is finished by the next.
// This file composes the steps, each in its own file, behind the member's lock and the public copies.
import { isBusy } from "../../shared/busy.ts";
import type { TurnFor } from "../../shared/documents/page-lease.ts";
import type { Did } from "../../shared/identity/index.ts";
import { asOneView } from "../../shared/one-view.ts";
import { createBlocks } from "./blocks.ts";
import { createChosen } from "./chosen.ts";
import { createContext, type Watch } from "./context.ts";
import type { EndedAction } from "./contracts.ts";
import { DONE, idShown, isYesToShown } from "./ended.ts";
import { createFollows } from "./follows.ts";
import { createFriendships, type Missing } from "./friendships.ts";
import { createInbox, endingsIn, type Fetched, PAGE_PATIENCE_MS, SYNC_PATIENCE_MS, type Visit } from "./inbox.ts";
import { readPlace } from "./place.ts";
import { createPublisher } from "./publish.ts";
import { type Begun, createRemovals, type Removed } from "./removals.ts";
import {
  CHANGED,
  fail,
  idOf,
  INBOX,
  OK,
  spaceOf,
  UNREACHED,
  type Asked,
  type GraphPorts,
  type Kind,
  type Notice,
  type Outcome,
  type Request,
  type Changed,
  type Failure,
} from "./types.ts";

export type { Removed } from "./removals.ts";
export {
  ANSWER,
  BLOCK,
  CHOSEN_LIMIT,
  FOLLOW,
  FRIEND,
  INBOX,
  MUTE,
  spaceOf,
  UNREAD,
  type Failure,
  type GraphPorts,
} from "./types.ts";

/** What a visit to an inactive member goes by: the endings in their inbox, and none when they have no inbox to read. */
function onlyEndings(me: Did, read: Outcome<Fetched>): Outcome<Fetched> {
  if (read.ok) return { ok: true, value: endingsIn(read.value) };
  if (read.failure !== "failed") return read;
  return { ok: true, value: { space: spaceOf(me, INBOX), batches: [], cursor: undefined } };
}

export function createGraph(ports: GraphPorts) {
  const ctx = createContext(ports);
  const follows = createFollows(ctx);
  const friendships = createFriendships(ctx);
  const blocks = createBlocks(ctx, follows);
  const inbox = createInbox(ctx, friendships, blocks);
  const chosen = createChosen(ctx);
  const removals = createRemovals(ctx, {
    remove_chosen: {
      off: chosen.unchoose,
      finish: async (_ended, off) => {
        const done = await off();
        return done.ok ? DONE : done;
      },
    },
    remove_follower: {
      off: ({ actor, other }) => ctx.takeOff(actor, ["sh.unset.space.followers"], [other]),
      finish: follows.finishRemoveFollower,
      overtaken: follows.followedAgain,
    },
    unfollow: {
      off: follows.leaveFollowers,
      finish: follows.finishUnfollow,
      see: follows.see,
      settle: inbox.settleUnfollow,
    },
    end_friendship: {
      off: friendships.unfriend,
      finish: friendships.finishEnd,
      see: friendships.see,
      settle: friendships.settleEnd,
    },
    block: {
      off: blocks.shutOut,
      finish: blocks.finishBlock,
      see: blocks.see,
      last: ({ actor, other }) => blocks.blockInChat(actor, other),
    },
  });
  const { publish, publishing } = createPublisher(ctx);

  const graph = {
    side: follows.side,
    access: follows.access,
    relationship: follows.relationship,

    /**
     * Follows `other`, or asks them to be friends. Anyone may follow anyone: the follow is made at
     * once, `other`'s followers list included, with `other`'s own grant, unless `other` blocked the member. A
     * friendship is asked for, and holds once `other` approves: the member's side waits as pending, by its name.
     */
    ask: async (me: Did, other: Did, watching: Watch, kind: Kind): Promise<Outcome<Asked>> => {
      if (me === other) return fail("self");
      if (kind === "friend") return friendships.ask(me, other, watching);
      const followed = await follows.follow(me, other, inbox.sync, watching);
      return followed.ok ? { ok: true, value: { state: followed.value } } : followed;
    },

    /** Answers a friend request the member received: approving makes them friends and tells the asker. */
    answer: (
      me: Did,
      other: Did,
      watching: Watch,
      approved: boolean,
      shown: string,
    ): Promise<Outcome<undefined, Failure | Changed>> =>
      friendships.answer(me, other, approved, shown, inbox.sync, watching),

    ensureInbox: inbox.ensureInbox,
    settleInbox: inbox.settleInbox,
    sendPending: inbox.sendPending,
    applyNotices: inbox.applyNotices,
    ...blocks,
    ...chosen,
  };

  // The composition root supplies a cross-replica actor lock. Internal calls use `graph`, avoiding nested locks.
  const locked =
    <Args extends readonly unknown[], T, F = Failure>(
      operation: (me: Did, ...args: Args) => Promise<Outcome<T, F>>,
      about?: TurnFor,
    ) =>
    async (me: Did, ...args: Args): Promise<Outcome<T, F | Failure>> => {
      try {
        const work = () => operation(me, ...args);
        return ports.serialize ? await ports.serialize(me, work, about) : await work();
      } catch (error) {
        return fail(isBusy(error) ? "busy" : "failed");
      }
    };
  /** The same, for what only takes away. */
  const lockedToEnd = (operation: (me: Did) => Promise<Outcome>) => locked(operation, { removal: true });
  /**
   * A read of what one member's own records say now, which no lock makes truer. Others ask it about a member too, and
   * that member's server may be slow, so it holds none.
   */
  const reading =
    <Args extends readonly unknown[], T>(read: (me: Did, ...args: Args) => Promise<Outcome<T>>) =>
    (me: Did, ...args: Args): Promise<Outcome<T>> =>
      read(me, ...args).catch(() => fail("failed"));
  /** Ends a relationship, and brings the public copies in line. */
  const ending = (work: (me: Did) => Promise<Outcome>) =>
    lockedToEnd(async (me: Did) => {
      const done = await work(me);
      return done.ok ? publish(me) : done;
    });
  /** `elsewhere`, where `other`'s server is not ours: a slow one leaves the blocks of others a place. */
  const turnsWith = (own: typeof lockedToEnd) => (other: Did) => ({
    own,
    apart: () => ports.isElsewhere?.(other).catch(() => true) ?? Promise.resolve(false),
    elsewhere: (work: (me: Did) => Promise<Outcome>) => locked(work, { removal: true, other }),
  });
  const endingWith = turnsWith(ending);
  const removing = (...actions: readonly EndedAction[]) => removals.remove(actions, endingWith);
  const unchoose = removals.remove(["remove_chosen"], turnsWith(lockedToEnd));
  const ends = { follow: removing("unfollow"), friend: removing("end_friendship") } as const;
  /**
   * `operation`, which lets `other` in, once an earlier end of the same (`action`) is finished. What was asked for last
   * holds: nobody is let in when either ended something after this was asked and while it waited for the lock, finished
   * or not. `admit` asks again around the write, which the lock does not cover on the other person's side. `watching` is
   * from when it was asked for: a step that took the lock before, and may have lost it, hands on the watch of its start.
   */
  const lettingInSince =
    <Args extends readonly unknown[], T, F = Failure>(
      action: EndedAction,
      operation: (me: Did, other: Did, watching: Watch, ...args: Args) => Promise<Outcome<T, F>>,
    ) =>
    (me: Did, other: Did, watching: Watch, ...args: Args): Promise<Outcome<T, F | Failure>> =>
      locked(
        async (): Promise<Outcome<T, F | Failure>> => {
          const first = await removals.finishFirst(me, other, action);
          if (!first.ok) return first;
          // Whoever asked was active then, and may no longer be after the wait for the lock.
          if (!(await ports.active(me))) return fail("failed");
          // Asked after that: one that began just before it was finished and forgotten there with the earlier one.
          if (!(await watching.unchanged())) return fail("failed");
          const settles = first.value;
          return operation(me, other, settles === undefined ? watching : { ...watching, settles }, ...args);
        },
        { other },
      )(me);
  const lettingIn = <Args extends readonly unknown[], T, F = Failure>(
    action: EndedAction,
    operation: (me: Did, other: Did, watching: Watch, ...args: Args) => Promise<Outcome<T, F>>,
  ) => {
    const letIn = lettingInSince(action, operation);
    return async (me: Did, other: Did, ...args: Args): Promise<Outcome<T, F | Failure>> => {
      const watching = await ctx.watch(me, other).catch(() => null);
      return watching === null ? fail("failed") : letIn(me, other, watching, ...args);
    };
  };
  /** `operation`, and once it has let `other` in, what it settles is over (`Watch`). */
  const settling =
    <Args extends readonly unknown[], T, F = Failure>(
      operation: (me: Did, other: Did, watching: Watch, ...args: Args) => Promise<Outcome<T, F>>,
    ) =>
    async (me: Did, other: Did, watching: Watch, ...args: Args): Promise<Outcome<T, F | Failure>> => {
      const done = await operation(me, other, watching, ...args);
      if (!done.ok || watching.settles === undefined) return done;
      const over = await removals.settled(watching.settles);
      return over.ok ? done : over;
    };
  const answers = {
    yes: lettingIn("end_friendship", publishing(settling(graph.answer))),
    // It lets nobody in, so it settles nothing.
    no: lettingIn("end_friendship", publishing(graph.answer)),
  } as const;
  const declined = removals.declined(endingWith);
  const approving = reading(friendships.approving);
  /**
   * Records a no to the request `shown`. Only reading one without an id tells whether it is still that one, and a yes to
   * one does not say which it is to. So it is read in the turn in which the no is recorded: every yes takes a turn too,
   * and one from before is then to no later request. What cannot be known changes nothing.
   */
  const decline = async (me: Did, other: Did, shown: string, yes: string | undefined) => {
    const note = async (): Promise<Outcome<Begun, Failure | Changed>> => {
      const begun = await removals.decline(me, other, shown, yes);
      return begun === null ? fail("failed") : { ok: true, value: begun };
    };
    if (idShown(shown) !== undefined) return note();
    const noteThere = async () => {
      const there = await friendships.isThere(me, other, shown);
      if (!there.ok) return there;
      return there.value ? note() : CHANGED;
    };
    return locked(noteThere, { removal: true, other })(me);
  };
  /**
   * Answers the friend request the member was `shown`, as the inbox names it, and no other one of `other`'s
   * (`friendship_changed`). A no to one with an id holds in any case: `waiting` when the member's server is still to be told.
   */
  const answer = async (
    me: Did,
    other: Did,
    approved: boolean,
    shown: string,
  ): Promise<Outcome<Removed | undefined, Failure | Changed>> => {
    if (approved) return answers.yes(me, other, true, shown);
    const isToAnother = (yes: { readonly yes: unknown } | null) => yes === null || !isYesToShown(yes.yes, shown);
    // Before the lock: the graph job may hold it, about to finish the yes that this takes back.
    let yes = await approving(me, other);
    if (yes.ok && isToAnother(yes.value)) {
      const said = await answers.no(me, other, false, shown);
      if (said.ok) return said;
      yes = said.failure === "pds_unreachable" ? UNREACHED : await approving(me, other);
      if (yes.ok && (yes.value === null || (said.failure !== "failed" && isToAnother(yes.value)))) return said;
    }
    if (!yes.ok && yes.failure !== "pds_unreachable") return yes;
    const noted = await decline(me, other, shown, yes.ok ? idOf(yes.value?.yes) : undefined);
    if (!noted.ok) return noted;
    const done = await declined(me, other, noted.value);
    return done.ok && !done.value.waiting ? OK : done;
  };
  // A block ends the member's own follow and friendship too, each finished as when they end only that.
  const SHUT_OUT = ["block", "unfollow", "end_friendship"] as const;
  const lift = lettingInSince("block", settling(graph.unblock));
  const pick = lettingIn("remove_chosen", settling(graph.choose));
  const asks = {
    follow: lettingIn("unfollow", publishing(settling(graph.ask))),
    friend: lettingIn("end_friendship", publishing(settling(graph.ask))),
  } as const;
  const sync = reading(async (me: Did, other: Did): Promise<Outcome> => {
    const left = await inbox.noticesFrom(me, other, SYNC_PATIENCE_MS);
    if (!left.ok) return left;
    return left.value.length === 0 ? OK : locked(graph.applyNotices)(me, other, left.value);
  });
  return {
    side: reading(graph.side),
    /** What the viewer holds and what ended, for a page to say which audience spaces to ask. */
    access: reading(graph.access),
    ask: (me: Did, other: Did, kind: Kind): Promise<Outcome<Asked>> => asks[kind](me, other, kind),
    /**
     * Withdraws a request, or ends a follow or a friendship, telling the other account when it had accepted. `friendship`:
     * the one the member was shown. Where they have another one by now it is `friendship_changed`, and nothing is done.
     */
    end: async (me: Did, other: Did, kind: Kind, friendship?: string): Promise<Outcome<Removed, Failure | Changed>> => {
      if (kind !== "friend" || friendship === undefined || me === other) return ends[kind](me, other);
      const meant = await friendships.named(me, other, friendship);
      if (!meant.ok) return meant;
      if (meant.value === "over" || meant.value === "waits")
        return { ok: true, value: { waiting: meant.value === "waits" } };
      return ends.friend(me, other, { end_friendship: meant.value });
    },
    answer,
    /** Stops `other` following the member, and tells them. */
    removeFollower: removing("remove_follower"),
    /**
     * One part of the inbox, from the start or after `cursor`; the `cursor` it answers asks for the next part. The
     * remote reads run outside the lock, so a slow host cannot hold up the member's block or answer. `incomplete`: what
     * somebody in this part left could not be read or taken in, so a request may be missing.
     */
    async inbox(
      me: Did,
      cursor?: string,
    ): Promise<Outcome<{ requests: Request[]; notices: Notice[]; cursor?: string; incomplete?: true }>> {
      try {
        const space = await locked(graph.ensureInbox)(me);
        if (!space.ok) return space;
        const fetched = await inbox.fetchInbox(me, space.value, cursor, PAGE_PATIENCE_MS);
        if (!fetched.ok) return fetched;
        const settled = await locked(publishing(graph.settleInbox))(me, fetched.value);
        if (!settled.ok) return settled;
        const { requests, notices, later, unread, cursor: next } = settled.value;
        const rest = {
          ...(next === undefined ? {} : { cursor: next }),
          ...(later || unread ? { incomplete: true as const } : {}),
        };
        return { ok: true, value: { requests, notices, ...rest } };
      } catch {
        return fail("failed");
      }
    },
    hidden: locked(graph.hidden),
    safety: reading(graph.safety),
    /** Whether the member blocked `other`, from the moment they asked. */
    blocked: reading(ctx.blocked),
    /** Blocks `other`, on the chat side too. */
    block: removing(...SHUT_OUT),
    /**
     * Brings the member's side with `other` up to date from the notices `other` left them: a profile shows a follow or
     * friendship accepted, or ended, as soon as it is. As in `inbox`, the lock is free while `other`'s host is read.
     */
    sync,
    /** All the member keeps about `other`, brought up to date first; when that fails it is as it was. */
    relationship: reading((me: Did, other: Did) =>
      asOneView(async () => {
        await sync(me, other);
        return graph.relationship(me, other);
      }),
    ),
    /**
     * Lifts a block. First it is finished, whoever made it: what it ends would come back with the next visit. The block
     * stays when that does not work, and when either ended anything after this was asked: these are several turns with the
     * lock, so a newer block may come between them.
     */
    unblock: async (me: Did, other: Did): Promise<Outcome> => {
      const watching = await ctx.watch(me, other).catch(() => null);
      if (watching === null) return fail("failed");
      const left = await locked(graph.unfinished)(me, other);
      if (!left.ok) return left;
      if (!left.value) return lift(me, other, watching);
      const begun = await removals.begin(SHUT_OUT, me, other, watching.since);
      if (begun === null) return fail("failed");
      const over = await removals.complete(begun, me, endingWith(other), false);
      if (!over.ok) return over;
      if (over.value.waiting) return fail("pds_unreachable");
      return lift(me, other, ctx.watchFrom(me, other, begun.since));
    },
    mute: locked(graph.mute),
    chosen: reading(graph.chosen),
    /** Adds `other` to the people the member picked (`on`), once an earlier removal is finished, or takes them off. */
    choose: async (me: Did, other: Did, on: boolean): Promise<Outcome<Removed>> => {
      if (!on) return unchoose(me, other);
      const added = await pick(me, other);
      return added.ok ? { ok: true, value: { waiting: false } } : added;
    },
    /**
     * Finishes what the member ended and what others ended with them, checks the lists someone was put on, retries
     * portable deliveries, consumes inbox updates and takes blocked accounts off the member's lists: one visit of the
     * graph job. It takes the inbox writers it has time for and answers the `place` the next one goes on from; the
     * caller keeps it. `againMs` is when a list has to be looked at once more. While the member's account is inactive it
     * only takes away, and the visit their return asks for does the rest. As in `inbox`, the lock is free while other people's hosts are read.
     */
    async reconcile(me: Did, place?: string): Promise<Visit> {
      // What the member ended goes before anything that could let someone in.
      const { stopped: from, away } = readPlace(me, place);
      const removed = await locked(removals.finishAll)(me);
      const sent = await locked(graph.sendPending)(me);
      const active = sent.ok && sent.value.active;
      const read = sent.ok
        ? await inbox.fetchInbox(me, sent.value.space, from?.cursor).catch(() => fail("failed"))
        : sent;
      const fetched = active ? read : onlyEndings(me, read);
      const accepted = active && fetched.ok ? await inbox.fetchAcceptances(me, sent.value) : [];
      let next = from;
      let missing: readonly Missing[] = [];
      let againMs: number | null = null;
      const settle = async (repaired: Outcome<boolean>): Promise<Outcome<string | null>> => {
        if (!sent.ok) return sent;
        if (!fetched.ok) {
          // The host may no longer know the cursor, so a failed read starts over.
          next = undefined;
          return fetched;
        }
        // Asked again: other people's servers were read meanwhile, and the lock was waited for.
        const still = active && (await ports.active(me));
        const visit = still
          ? await inbox.settleNext(me, sent.value, fetched.value, accepted, repaired, from, away)
          : await inbox.settleNext(
              me,
              { ...sent.value, active: false },
              endingsIn(fetched.value),
              [],
              repaired,
              from,
              away,
            );
        next = visit.stopped;
        if (still) missing = visit.missing ?? [];
        return visit;
      };
      const visited = await locked(async (): Promise<Outcome<string | null>> => {
        // Whatever else fails, or cannot be read, whom the member blocked is off their lists.
        const settledInbox = await settle(await inbox.repairLists(me).catch(() => fail("failed")));
        const over = await removals.settleAll(me, away);
        const lists = await inbox.settleAdmissions(me, away);
        const failed = [settledInbox, over, lists].find(({ ok }) => !ok);
        // Only now has everyone who may ask a follower's server had their turn; one that failed may not have come to it.
        if (failed === undefined && next === undefined) away.finished();
        if (lists.ok) againMs = lists.value;
        const settled = failed !== undefined && !failed.ok ? failed : settledInbox;
        const published = await publish(me, true);
        return settled.ok && !published.ok ? published : settled;
      })(me);
      // The lock is free while other people's servers say whether they are friends still.
      const found = await friendships.lookFor(me, missing, away);
      const mended =
        found.looks.length === 0
          ? { ok: true as const, value: false }
          : await locked(async () => {
              const done = await friendships.putBack(me, found.looks);
              const published = done.ok && done.value ? await publish(me, true) : OK;
              return published.ok ? done : published;
            })(me);
      const more = mended.ok && (mended.value || found.more);
      const result = !visited.ok ? visited : !mended.ok ? mended : more ? { ok: true as const, value: null } : visited;
      const all = result.ok && !removed.ok ? removed : result;
      const left = away.place(next);
      const times = [againMs, away.nextMs()].filter((ms) => ms !== null);
      return {
        ...(all.ok ? { ok: true, value: all.value } : { ok: false, failure: all.failure }),
        ...(left === undefined ? {} : { place: left }),
        ...(times.length === 0 ? {} : { againMs: Math.min(...times) }),
      };
    },
    /** After the member changes publicFollows or publicFriends: publishes, or clears, both lists. */
    publish: locked((me: Did) => publish(me, true)),
  };
}

export type Graph = ReturnType<typeof createGraph>;
