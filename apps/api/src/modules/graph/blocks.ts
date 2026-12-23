// Blocks and mutes: the records in the member's private space and what a block ends.
import type { Did } from "../../shared/identity/index.ts";
import type { Context } from "./context.ts";
import type { Ended } from "./contracts.ts";
import { within } from "../../utils/within.ts";
import { blockEnded, DONE, madeSince, type Finished } from "./ended.ts";
import type { Follows } from "./follows.ts";
import {
  ANSWER,
  BLOCK,
  DELIVERY,
  FOLLOW,
  FRIEND,
  FRIEND_REQUEST,
  INBOX,
  MUTE,
  OK,
  fail,
  field,
  idOf,
  spaceOf,
  version,
  type Hidden,
  type Outcome,
} from "./types.ts";

/** How long lifting a block waits to read when the other person last asked to be friends. */
const ASKED_PATIENCE_MS = 2_000;

export function createBlocks(
  { ports, own, members, reader, ended, now, untellBoth, blocked: hasBlocked }: Context,
  follows: Follows,
) {
  const { notify } = follows;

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
   * Brings the records in line with a block: keeps it in the member's private space, bars `other` from the inbox, takes
   * them out of the member's followers, friends and people chosen, and what either was told about the other out of their
   * notifications. The member's own follow and friendship with them are ended beside it (./graph.ts). The notice that
   * tells a follower is best effort: an account that blocked the member first refuses it, and has ended its side.
   */
  async function finishBlock({ actor: me, other, askedAt, version }: Ended): Promise<Outcome<Finished>> {
    const kept = await own.put(me, BLOCK, other, { $type: BLOCK, subject: other, createdAt: askedAt });
    if (!kept.ok) return fail(kept.failure);
    const barred = await members.bar(me, [other]);
    if (!barred.ok) return fail(barred.failure);
    // A failure here is answered at the end: what the block takes away goes first.
    const untold = await untellBoth(me, other);
    const followers = await members.list(me, "sh.unset.space.followers");
    // Only a follower is told: anyone else would learn of the block from a notice about nothing. Told before they are
    // off the list, or a try cut off in between would leave nobody to tell.
    if (followers.ok && followers.value.includes(other)) await notify(me, other, "follower-removed", askedAt, version);
    const off = await takeOff(me, other);
    if (!off.ok) return off;
    return untold ? DONE : fail("failed");
  }

  /** Keeps a block on the chat side; with chat down it fails, and the blocker's next chat ticket adds it. */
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

  /** Takes `other` off every list of the member's. */
  async function takeOff(me: Did, other: Did): Promise<Outcome> {
    for (const type of ["sh.unset.space.followers", "sh.unset.space.friends", "sh.unset.space.chosen"] as const) {
      const dropped = await members.remove(me, type, [other]);
      if (!dropped.ok) return fail(dropped.failure);
    }
    return OK;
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
      const off = await takeOff(me, other);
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
   * A no to all `other` asked so far. It names the request they wait on, from their own record or the member's inbox:
   * by a clock that is ahead its date may be later. With their server away it is named once it is read (`unnamed`).
   */
  async function answerToAll(me: Did, other: Did): Promise<Record<string, unknown>> {
    const [waiting, left] = await Promise.all([
      within(own.get(other, FRIEND, me), ASKED_PATIENCE_MS, { ok: false, failure: "pds_unreachable" }),
      within(reader.read(me, spaceOf(me, INBOX), other, FRIEND_REQUEST, "self"), ASKED_PATIENCE_MS, {
        ok: false,
        reason: "unavailable",
      }),
    ]);
    const mine = waiting.ok ? waiting.value?.value : undefined;
    const requests = [field(mine, "state") === "pending" ? mine : undefined, left.ok ? left.value : undefined];
    const requestId = requests.map(idOf).find((id) => id !== undefined);
    const createdAt = now();
    const dates = requests
      .filter((request) => idOf(request) === undefined || idOf(request) !== requestId)
      .map((request) => field(request, "createdAt"))
      .filter((at): at is string => typeof at === "string" && madeSince(at, createdAt));
    return {
      $type: ANSWER,
      subject: other,
      kind: "friend",
      answer: "denied",
      createdAt,
      // One that has no id, or lies in the inbox beside a newer one, is covered by its date.
      until: dates.sort().at(-1) ?? createdAt,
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

  return { hidden, safety, finishBlock, blockInChat, unfinished, unblock, mute };
}

export type Blocks = ReturnType<typeof createBlocks>;
