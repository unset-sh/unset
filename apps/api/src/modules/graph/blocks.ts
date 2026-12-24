// Blocks and mutes: the records in the member's private space and what a block ends.
import type { Did } from "../../shared/identity/index.ts";
import { AUDIENCE_SPACES } from "../../shared/records/audience.ts";
import type { Context } from "./context.ts";
import { type Ended, type Seen, TO_TELL } from "./contracts.ts";
import { within } from "../../utils/within.ts";
import { blockEnded, DONE, madeSince, nameOf, type Finished, UNTOLD } from "./ended.ts";
import type { Follows } from "./follows.ts";
import { newestOf } from "./handshake.ts";
import { askElsewhere } from "./own-part.ts";
import {
  ANSWER,
  BLOCK,
  DELIVERY,
  FOLLOW,
  FRIEND,
  INBOX,
  MUTE,
  OK,
  UNREACHED,
  every,
  fail,
  field,
  stateOf,
  version,
  type Hidden,
  type Outcome,
} from "./types.ts";

export const ALL_LISTS = Object.values(AUDIENCE_SPACES);
/** Noted with a block that is not finished: `other` followed the member, and is still to be told that this is over. */
const FOLLOWED = TO_TELL.block;
const FOLLOWERS = AUDIENCE_SPACES.followers;

/** How long lifting a block waits to read when the other person last asked to be friends. */
const ASKED_PATIENCE_MS = 2_000;

export function createBlocks(
  { ports, own, members, takeOff, reader, ended, now, untellBoth, blocked: hasBlocked, handshake }: Context,
  follows: Follows,
) {
  const { tellTakenOff, undeliverable } = follows;
  const askingInVain = (askedAt: string) => (undeliverable("pds_unreachable", askedAt) ? DONE : UNREACHED);

  /** Whom the member blocked, from the moment they asked. The adapter reads every page or returns a failure. */
  async function everyBlocked(me: Did): Promise<Outcome<ReadonlySet<string>>> {
    // Before the records, which say so themselves once this is gone.
    const asked = (await ended.of(me)).filter(({ actor, action }) => actor === me && action === "block");
    const blocked = await own.list(me, BLOCK);
    if (!blocked.ok) return fail(blocked.failure);
    return { ok: true, value: new Set([...blocked.value.map(({ rkey }) => rkey), ...asked.map(({ other }) => other)]) };
  }

  /** Whom the member muted. Nobody loses or gets access by it, so what takes that away does not wait for it. */
  async function everyMuted(me: Did): Promise<Outcome<ReadonlySet<string>>> {
    const muted = await own.list(me, MUTE);
    return muted.ok ? { ok: true, value: new Set(muted.value.map(({ rkey }) => rkey)) } : fail(muted.failure);
  }

  /** Whom the member blocked and muted. */
  async function hidden(me: Did): Promise<Outcome<Hidden>> {
    const [blocked, muted] = await Promise.all([everyBlocked(me), everyMuted(me)]);
    if (!blocked.ok) return blocked;
    if (!muted.ok) return muted;
    return { ok: true, value: { blocked: blocked.value, muted: muted.value } };
  }

  /** Whether the member blocked and muted `other`. */
  async function safety(me: Did, other: Did): Promise<Outcome<{ blocked: boolean; muted: boolean }>> {
    // Before the records, as `blocked` reads them (./context.ts).
    const asked = blockEnded(await ended.between(me, other), me, other);
    const held = await own.getAll(me, [
      [BLOCK, other],
      [MUTE, other],
    ]);
    if (!held.ok) return fail(held.failure);
    const [block = null, mute = null] = held.value;
    return { ok: true, value: { blocked: asked || block !== null, muted: mute !== null } };
  }

  /**
   * Brings the records in line with a block: bars `other` from the inbox, takes them out of the member's followers,
   * friends and people chosen, keeps the block in the member's private space, and takes what either was told about the
   * other out of their notifications. The record comes after the lists, as a private space that is open to others takes
   * none (docs/protocol/spaces.md); until it is there, what they asked for holds (./ended.ts). The member's own follow
   * and friendship with them are ended beside it (./graph.ts). A follower is told as one the member takes off is, and
   * nothing waits for that: an account that blocked the member first refuses it, and has ended its side.
   *
   * Only the member's own server is asked until `other` is off every list. What comes after asks others too: leaving
   * the notice, and looking up the handle that notifications name `other` by.
   */
  async function finishBlock(each: Ended, off: () => Promise<Outcome>): Promise<Outcome<Finished>> {
    const { actor: me, other, askedAt, attempt, record: seen } = each;
    // Only a follower is told: anyone else would learn of the block from a notice about nothing. That they were one is
    // noted before they are off the list, or a try cut off in between would leave nobody to tell.
    const followers = await members.list(me, FOLLOWERS);
    const listed =
      attempt === FOLLOWED ||
      (seen !== undefined && seen !== null) ||
      (followers.ok && followers.value.includes(other));
    // The same block asked for again meanwhile takes over, and finds them off the list, so the note is for that one. Not
    // noted, they are told all the same unless this try is cut off; that must not keep them on the lists.
    if (listed) await ended.tellLater(each).catch(() => false);
    const shut = await off();
    const kept = await own.put(me, BLOCK, other, { $type: BLOCK, subject: other, createdAt: askedAt });
    if (!kept.ok) return fail(kept.failure);
    const untold = await askElsewhere(() => untellBoth(me, other), false);
    if (!shut.ok) return shut;
    const followed = listed || (seen === undefined && (await saysTheyFollow(other, me)));
    // Nobody is told only because it cannot be known, and it stays open until it can, for as long as a notice would.
    const told = followed === undefined ? askingInVain(askedAt) : followed ? await tellTakenOff(each) : DONE;
    // Their server being away keeps nothing of the block back.
    if (!told.ok && told.failure !== "pds_unreachable") return told;
    if (!untold) return fail("failed");
    return told.ok ? DONE : UNTOLD;
  }

  /** Whether `other` is on the member's followers list as they are blocked; an earlier try may have taken them off since. */
  const see = async (me: Did, other: Did): Promise<Seen | undefined> => {
    const followers = await members.list(me, FOLLOWERS);
    if (!followers.ok) return undefined;
    return followers.value.includes(other) ? { at: now() } : null;
  };

  /** Whether `other`'s own record has them follow `me`; undefined when it cannot be read. */
  async function saysTheyFollow(other: Did, me: Did): Promise<boolean | undefined> {
    const follow = await askElsewhere(() => own.get(other, FOLLOW, me), UNREACHED);
    if (!follow.ok) return undefined;
    return follow.value !== null && stateOf(follow.value.value) === "accepted";
  }

  /** Keeps `other` out of all the member shares and of their inbox. */
  const shutOut = ({ actor: me, other }: Ended): Promise<Outcome> => {
    const bar = async () => {
      const barred = await members.bar(me, [other]);
      return barred.ok ? OK : fail(barred.failure);
    };
    return every([bar(), takeOff(me, ALL_LISTS, [other])]);
  };

  /** Keeps a block on the chat side; with chat down it fails, to be tried again (./removals.ts). */
  const blockInChat = async (me: Did, other: Did): Promise<Outcome> =>
    (await ports.chat?.(me, other, true)) === false ? fail("failed") : OK;

  /**
   * Whether the member blocked `other` and their own records still hold something the block ends: another app made it, or
   * finishing it stopped half-way.
   */
  async function unfinished(me: Did, other: Did): Promise<Outcome<boolean>> {
    const blocked = await hasBlocked(me, other);
    if (!blocked.ok) return fail(blocked.failure);
    if (!blocked.value) return { ok: true, value: false };
    const [friend, follow, jobs] = await Promise.all([
      own.get(me, FRIEND, other),
      own.get(me, FOLLOW, other),
      own.list(me, DELIVERY),
    ]);
    if (!friend.ok) return fail(friend.failure);
    if (!follow.ok) return fail(follow.failure);
    if (!jobs.ok) return fail(jobs.failure);
    const accepting = jobs.value.some(
      ({ value }) => field(value, "subject") === other && field(value, "kind") === "friend-accepted",
    );
    const friends = friend.value !== null && field(friend.value.value, "state") !== "ended";
    return { ok: true, value: friends || follow.value !== null || accepting };
  }

  /**
   * Lifts a block, and nothing else: whatever `other` did before or during it lets them in nowhere and is not shown until
   * they do it anew. What they asked so far counts as answered, in the member's own record: to `other` it looks like a
   * request nobody answered yet, also when their next visit sends it again. A follow from then is on no list. What the
   * block ends has ended first (./graph.ts); it stays when that did not finish.
   */
  async function unblock(me: Did, other: Did): Promise<Outcome> {
    const left = await unfinished(me, other);
    if (!left.ok) return left;
    if (left.value) return fail("failed");
    const block = await own.get(me, BLOCK, other);
    if (!block.ok) return fail(block.failure);
    if (block.value !== null) {
      const off = await takeOff(me, ALL_LISTS, [other]);
      if (!off.ok) return off;
      const answered = await own.put(me, ANSWER, `friend:${other}`, await answerToAll(me, other));
      if (!answered.ok) return fail(answered.failure);
    }
    // The inbox takes no condition: with the lock gone, this may land after a newer block. A visit then bars them again
    // (`repairLists`), so one is asked for before, and stays unless the block went after it, under the same lock.
    const visit = await ports.ahead?.(me);
    const opened = await members.remove(me, INBOX, [other]);
    if (!opened.ok) return fail(opened.failure);
    const removed = await own.remove(me, BLOCK, other);
    if (!removed.ok) return fail(removed.failure);
    // The port logs its own failure; the visit then finds nothing to do.
    // ast-grep-ignore: no-silent-catch
    if (!opened.value.repeated) await visit?.().catch(() => undefined);
    return (await ports.chat?.(me, other, false)) === false ? fail("failed") : OK;
  }

  /**
   * A no to all `other` asked so far. By a clock that is ahead a request may be dated later than now, so that one is named,
   * from their own record or the member's inbox. Of two such the newest is, which is the only one that is read
   * (./handshake.ts). With their server away it is named once it is read (`unnamed`).
   */
  async function answerToAll(me: Did, other: Did): Promise<Record<string, unknown>> {
    const [waiting, left] = await Promise.all([
      within(own.get(other, FRIEND, me), ASKED_PATIENCE_MS, { ok: false, failure: "pds_unreachable" }),
      within(handshake.readRequest(reader, me, other), ASKED_PATIENCE_MS, {
        ok: false,
        reason: "unavailable",
      }),
    ]);
    const mine = waiting.ok ? waiting.value?.value : undefined;
    const requests = [field(mine, "state") === "pending" ? mine : undefined, left.ok ? left.value : undefined];
    const createdAt = now();
    const named = requests.filter((request) => nameOf(request) !== undefined);
    const ahead = named.filter((request) => madeSince(field(request, "createdAt"), createdAt));
    const requestId = nameOf(newestOf(ahead) ?? named[0]);
    return {
      $type: ANSWER,
      subject: other,
      kind: "friend",
      answer: "denied",
      createdAt,
      // By the member's own clock: a date the other person wrote would answer what they ask from now on too.
      until: createdAt,
      ...version(requestId),
    };
  }

  /** Mutes `other` (`on`) or unmutes them: only what unset shows the member changes. */
  async function mute(me: Did, other: Did, on: boolean): Promise<Outcome> {
    if (me === other) return fail("self");
    const done = on
      ? await own.put(me, MUTE, other, { $type: MUTE, subject: other, createdAt: now() })
      : await own.remove(me, MUTE, other);
    return done.ok ? OK : fail(done.failure);
  }

  return {
    hidden,
    everyBlocked,
    everyMuted,
    see,
    safety,
    finishBlock,
    shutOut,
    blockInChat,
    unfinished,
    unblock,
    mute,
  };
}

export type Blocks = ReturnType<typeof createBlocks>;
