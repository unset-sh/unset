// Blocks and mutes: the records in the member's private space and what a block ends.
import type { Did } from "../../shared/identity/index.ts";
import type { Context } from "./context.ts";
import type { Follows } from "./follows.ts";
import type { Friendships } from "./friendships.ts";
import {
  BLOCK,
  FRIEND,
  FOLLOW,
  INBOX,
  MUTE,
  OK,
  REQUEST,
  SIDE,
  fail,
  field,
  grantGone,
  idOf,
  spaceOf,
  stateOf,
  type Hidden,
  type Outcome,
} from "./types.ts";

export function createBlocks(
  { ports, own, foreign, members, now, tell, untell }: Context,
  follows: Follows,
  friendships: Friendships,
) {
  const { side, notify } = follows;
  const { endFriend, sendRequest } = friendships;

  /** Whom the member blocked and muted. The adapter reads every page or returns a failure. */
  async function hidden(me: Did): Promise<Outcome<Hidden>> {
    const [blocked, muted] = await Promise.all([own.list(me, BLOCK), own.list(me, MUTE)]);
    if (!blocked.ok) return fail(blocked.failure);
    if (!muted.ok) return fail(muted.failure);
    const dids = (records: readonly { readonly rkey: string }[]) => new Set(records.map((record) => record.rkey));
    return { ok: true, value: { blocked: dids(blocked.value), muted: dids(muted.value) } };
  }

  /** Whether the member blocked and muted `other`. */
  async function safety(me: Did, other: Did): Promise<Outcome<{ blocked: boolean; muted: boolean }>> {
    const [blocked, muted] = await Promise.all([own.get(me, BLOCK, other), own.get(me, MUTE, other)]);
    if (!blocked.ok) return fail(blocked.failure);
    if (!muted.ok) return fail(muted.failure);
    return { ok: true, value: { blocked: blocked.value !== null, muted: muted.value !== null } };
  }

  /**
   * Blocks `other`: keeps the block in the member's private space, bars them from the inbox, takes them out of the
   * member's followers, friends and people chosen, takes their friend request out of the member's notifications, and
   * ends the member's follow and friendship with them. The notices that tell them are best effort: an account that
   * blocked the member first refuses them, and has ended its side.
   */
  async function block(me: Did, other: Did): Promise<Outcome> {
    if (me === other) return fail("self");
    const kept = await own.put(me, BLOCK, other, { $type: BLOCK, subject: other, createdAt: now() });
    if (!kept.ok) return fail(kept.failure);
    const barred = await members.bar(me, [other]);
    if (!barred.ok) return fail(barred.failure);
    // A failure here is answered at the end: what the block takes away goes first.
    const untold = await untell(me, other);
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
      if (current.value === "accepted") {
        const dropped = await members.remove(other, "sh.unset.space.followers", [me]);
        const told = await notify(me, other, "follow-ended");
        // Their worker takes the member off once told. With neither done, the follow stays for a retry to find.
        if (!dropped.ok && !grantGone(dropped.failure) && !told.ok) return fail(dropped.failure);
      }
      const removed = await own.remove(me, SIDE[kind], other);
      if (!removed.ok) return fail(removed.failure);
    }
    // Last, so a chat outage leaves only the chat side missing, which the blocker's next chat ticket adds.
    const ignored = await ports.chat?.(me, other, true);
    return ignored === false || !untold ? fail("failed") : OK;
  }

  /**
   * Lifts a block: lets `other` write to the inbox again. Nothing the block ended comes back, but a follow or friend
   * request `other` made while blocked goes through now, read with their grant; with it gone they stay as they were.
   */
  async function unblock(me: Did, other: Did): Promise<Outcome> {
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
  }

  /** Mutes `other` (`on`) or unmutes them: only what unset shows the member changes. */
  async function mute(me: Did, other: Did, on: boolean): Promise<Outcome> {
    if (me === other) return fail("self");
    const done = on
      ? await own.put(me, MUTE, other, { $type: MUTE, subject: other, createdAt: now() })
      : await own.remove(me, MUTE, other);
    return done.ok ? OK : fail(done.failure);
  }

  return { hidden, safety, block, unblock, mute };
}

export type Blocks = ReturnType<typeof createBlocks>;
