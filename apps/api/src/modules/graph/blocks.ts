// Blocks and mutes: the records in the member's private space and what a block ends.
import type { Did } from "../../shared/identity/index.ts";
import type { Context } from "./context.ts";
import type { Ended } from "./contracts.ts";
import { within } from "../../utils/within.ts";
import { DONE, type Finished } from "./ended.ts";
import type { Follows } from "./follows.ts";
import {
  ANSWER,
  BLOCK,
  FRIEND_REQUEST,
  INBOX,
  MUTE,
  OK,
  fail,
  field,
  spaceOf,
  type Hidden,
  type Outcome,
} from "./types.ts";

/** How long lifting a block waits to read when the other person last asked to be friends. */
const ASKED_PATIENCE_MS = 2_000;

export function createBlocks(
  { ports, own, members, reader, ended, now, untell, blocked: hasBlocked }: Context,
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
   * Lifts a block, and nothing else: whatever `other` did before or during it lets them in nowhere and is not shown until
   * they do it anew. What they asked so far counts as answered, in the member's own record: to `other` it looks like a
   * request nobody answered yet, also when their next visit sends it again. A follow from then is on no list.
   */
  async function unblock(me: Did, other: Did): Promise<Outcome> {
    const block = await own.get(me, BLOCK, other);
    if (!block.ok) return fail(block.failure);
    if (block.value !== null) {
      const answered = await own.put(me, ANSWER, `friend:${other}`, {
        $type: ANSWER,
        subject: other,
        kind: "friend",
        answer: "denied",
        createdAt: await sinceAsked(me, other),
      });
      if (!answered.ok) return fail(answered.failure);
    }
    const opened = await members.remove(me, INBOX, [other]);
    if (!opened.ok) return fail(opened.failure);
    const removed = await own.remove(me, BLOCK, other);
    if (!removed.ok) return fail(removed.failure);
    return (await ports.chat?.(me, other, false)) === false ? fail("failed") : OK;
  }

  /** Now, or when `other` says they last asked, where their clock is ahead. Their server may be away: then now. */
  async function sinceAsked(me: Did, other: Did): Promise<string> {
    const asked = reader.read(me, spaceOf(me, INBOX), other, FRIEND_REQUEST, "self");
    const left = await within(asked, ASKED_PATIENCE_MS, { ok: false, reason: "unavailable" });
    const at = left.ok ? field(left.value, "createdAt") : undefined;
    const today = now();
    return typeof at === "string" && Date.parse(at) > Date.parse(today) ? at : today;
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
