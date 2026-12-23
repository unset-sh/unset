// Blocks and mutes: the records in the member's private space and what a block ends.
import type { Did } from "../../shared/identity/index.ts";
import type { Context, Watch } from "./context.ts";
import type { Ended } from "./contracts.ts";
import { DONE, type Finished, madeSince } from "./ended.ts";
import type { Follows } from "./follows.ts";
import type { Friendships } from "./friendships.ts";
import {
  BLOCK,
  FRIEND,
  FOLLOW,
  INBOX,
  MUTE,
  OK,
  fail,
  field,
  idOf,
  stateOf,
  type Hidden,
  type Outcome,
} from "./types.ts";

export function createBlocks(
  { ports, own, members, ended, now, tell, untell, blocked: hasBlocked, admit }: Context,
  follows: Follows,
  friendships: Friendships,
) {
  const { notify } = follows;
  const { admits, sendRequest } = friendships;

  /** Whom the member blocked, from the moment they asked, and muted. The adapter reads every page or returns a failure. */
  async function hidden(me: Did): Promise<Outcome<Hidden>> {
    // Before the records, which say so themselves once this is gone.
    const asked = (await ended.of(me)).filter(({ actor, action }) => actor === me && action === "block");
    const [blocked, muted] = await Promise.all([own.list(me, BLOCK), own.list(me, MUTE)]);
    if (!blocked.ok) return fail(blocked.failure);
    if (!muted.ok) return fail(muted.failure);
    const dids = (records: readonly { readonly rkey: string }[]) => new Set(records.map((record) => record.rkey));
    return {
      ok: true,
      value: {
        blocked: new Set([...dids(blocked.value), ...asked.map(({ other }) => other)]),
        muted: dids(muted.value),
      },
    };
  }

  /** Whether the member blocked and muted `other`. */
  async function safety(me: Did, other: Did): Promise<Outcome<{ blocked: boolean; muted: boolean }>> {
    const [blocked, muted] = await Promise.all([hasBlocked(me, other), own.get(me, MUTE, other)]);
    if (!blocked.ok) return fail(blocked.failure);
    if (!muted.ok) return fail(muted.failure);
    return { ok: true, value: { blocked: blocked.value, muted: muted.value !== null } };
  }

  /**
   * Brings the records in line with a block: keeps it in the member's private space, bars `other` from the inbox, takes
   * them out of the member's followers, friends and people chosen, and their friend request out of the member's
   * notifications. The member's own follow and friendship with them are ended beside it (./graph.ts). The notice that
   * tells a follower is best effort: an account that blocked the member first refuses it, and has ended its side.
   */
  async function finishBlock({ actor: me, other, askedAt, version }: Ended): Promise<Outcome<Finished>> {
    const kept = await own.put(me, BLOCK, other, { $type: BLOCK, subject: other, createdAt: askedAt });
    if (!kept.ok) return fail(kept.failure);
    const barred = await members.bar(me, [other]);
    if (!barred.ok) return fail(barred.failure);
    // A failure here is answered at the end: what the block takes away goes first.
    const untold = await untell(me, other);
    const followers = await members.list(me, "sh.unset.space.followers");
    // Only a follower is told: anyone else would learn of the block from a notice about nothing. Told before they are
    // off the list, or a try cut off in between would leave nobody to tell.
    if (followers.ok && followers.value.includes(other)) await notify(me, other, "follower-removed", askedAt, version);
    for (const type of ["sh.unset.space.followers", "sh.unset.space.friends", "sh.unset.space.chosen"] as const) {
      const dropped = await members.remove(me, type, [other]);
      if (!dropped.ok) return fail(dropped.failure);
    }
    return untold ? DONE : fail("failed");
  }

  /** Keeps a block on the chat side; with chat down it fails, and the blocker's next chat ticket adds it. */
  const blockInChat = async (me: Did, other: Did): Promise<Outcome> =>
    (await ports.chat?.(me, other, true)) === false ? fail("failed") : OK;

  /**
   * Lifts a block: lets `other` write to the inbox again. Nothing from before the block comes back: their follow may still
   * say accepted, when they have not read that it ended. A follow or friend request `other` made while blocked goes
   * through now, read with their grant; with it gone they stay as they were. A second try finds no block to compare a
   * follow with, and adds nobody.
   */
  async function unblock(me: Did, other: Did, watching: Watch): Promise<Outcome> {
    const opened = await members.remove(me, INBOX, [other]);
    if (!opened.ok) return fail(opened.failure);
    const block = await own.get(me, BLOCK, other);
    if (!block.ok) return fail(block.failure);
    const blockedAt = field(block.value?.value, "createdAt");
    const removed = await own.remove(me, BLOCK, other);
    if (!removed.ok) return fail(removed.failure);
    const [follows, asked] = await Promise.all([own.get(other, FOLLOW, me), own.get(other, FRIEND, me)]);
    const follow = follows.ok ? follows.value?.value : undefined;
    if (
      typeof blockedAt === "string" &&
      follow !== undefined &&
      stateOf(follow) === "accepted" &&
      madeSince(field(follow, "createdAt"), blockedAt)
    ) {
      const added = await admit(me, other, "sh.unset.space.followers", watching);
      if (!added.ok) return added;
      await tell(me, "new_follower", other);
    }
    const request = asked.ok ? asked.value?.value : undefined;
    const requestId = idOf(request);
    const createdAt = field(request, "createdAt");
    if (field(request, "state") === "pending" && requestId !== undefined && typeof createdAt === "string") {
      const sent = await sendRequest(other, me, requestId, createdAt);
      // One the member's preference shuts out stays hidden in the inbox, and is not announced either.
      const open = await admits(me, other);
      if (sent.ok && open.ok && open.value) await tell(me, "friend_request", other);
    }
    return (await ports.chat?.(me, other, false)) === false ? fail("failed") : OK;
  }

  /** Mutes `other` (`on`) or unmutes them: only what unset shows the member changes. */
  async function mute(me: Did, other: Did, on: boolean): Promise<Outcome> {
    if (me === other) return fail("self");
    const done = on
      ? await own.put(me, MUTE, other, { $type: MUTE, subject: other, createdAt: now() })
      : await own.remove(me, MUTE, other);
    return done.ok ? OK : fail(done.failure);
  }

  return { hidden, safety, finishBlock, blockInChat, unblock, mute };
}

export type Blocks = ReturnType<typeof createBlocks>;
