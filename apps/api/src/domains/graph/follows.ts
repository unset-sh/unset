// A member's follows: the follow itself, their side of it, ending it and the notices to the other account.
import type { Did } from "../identity/index.ts";
import type { Context } from "./context.ts";
import {
  DONE,
  type Ended,
  type Finished,
  followEndedBy,
  friendEndedBy,
  madeElsewhere,
  madeSince,
  type Seen,
  seenOf,
  STANDS,
} from "./ended.ts";
import {
  FOLLOW,
  FOLLOW_REQUEST,
  INBOX,
  NOTICE,
  OK,
  SIDE,
  fail,
  field,
  spaceOf,
  stateOf,
  theirs,
  type Outcome,
  type State,
  type Kind,
  type Failure,
} from "./types.ts";

/** How long a removal goes on telling someone whose server does not answer. Who is let in never rests on it. */
const NOTICE_MS = 7 * 24 * 60 * 60 * 1_000;

export function createFollows({
  ports,
  own,
  foreign,
  members,
  ended: endings,
  now,
  tell,
  blocked: hasBlocked,
  watch,
}: Context) {
  /** Takes back a follow whose listing failed; a failure to take it back is the one answered. */
  async function undo(me: Did, other: Did, failure: Failure): Promise<Outcome<State>> {
    const undone = await own.remove(me, FOLLOW, other);
    return fail(undone.ok ? failure : undone.failure);
  }

  /**
   * A follow, made at once on both sides. When `other` blocked the member only the member's side is made, so the
   * block is never revealed; `unblock` adds them to the followers then. An earlier removal by `other` that is not
   * finished is over with it: anyone may follow again. One asked for since (`unchanged`) wins. `sync` brings the member's
   * side up to date with what `other` left.
   */
  async function follow(
    me: Did,
    other: Did,
    sync: (me: Did, other: Did) => Promise<Outcome<unknown>>,
    unchanged: () => Promise<boolean>,
  ): Promise<Outcome<State>> {
    if (!(await ports.isMember(other))) return fail("inbox_missing");
    const removalIn = (ended: readonly Ended[]) =>
      ended.find((each) => each.actor === other && each.action === "remove_follower");
    const before = await endings.between(me, other);
    const [lost, removed] = [lastLoss(before, me, other), removalIn(before)];
    const [blocked, held] = await Promise.all([hasBlocked(other, me), side(me, other, "follow")]);
    if (!blocked.ok) return fail(theirs(blocked.failure));
    if (!held.ok) return held;
    let current = held;
    if (held.value === "accepted") {
      // `other` may have ended this one in a notice not read yet, which would then end the new one with it.
      const synced = await sync(me, other);
      if (!synced.ok) return synced;
      const left = await side(me, other, "follow");
      if (!left.ok) return left;
      current = left;
    }
    const made = current.value !== "accepted";
    if (made) {
      const at = now();
      // Later than the removal or block, whichever clock is behind, or it would count as the follow that ended.
      const createdAt = lost === undefined || madeSince(at, lost) ? at : new Date(Date.parse(lost) + 1).toISOString();
      const kept = await own.put(me, FOLLOW, other, {
        $type: FOLLOW,
        subject: other,
        state: "accepted",
        createdAt,
      });
      if (!kept.ok) return fail(kept.failure);
    }
    // Following already, there is nothing to add that something ended meanwhile would have to take back.
    const there = made || blocked.value ? undefined : await members.list(other, "sh.unset.space.followers");
    if (!blocked.value && !(there?.ok === true && there.value.includes(me))) {
      const admitted = await members.add(other, "sh.unset.space.followers", [me]);
      if (!admitted.ok) return made ? undo(me, other, theirs(admitted.failure)) : fail(theirs(admitted.failure));
      // A block made while this follow was on its way removed the member before the add landed: read it again.
      const since = await hasBlocked(other, me);
      if (!since.ok || since.value) await members.remove(other, "sh.unset.space.followers", [me]);
      if (!since.ok) return made ? undo(me, other, theirs(since.failure)) : fail(theirs(since.failure));
      // Either ended something meanwhile, and that may be finished by now: it was asked for last, so it holds.
      if (!since.value && !(await unchanged())) {
        const off = await members.remove(other, "sh.unset.space.followers", [me]);
        if (!off.ok) return fail(theirs(off.failure));
        return made ? undo(me, other, "failed") : fail("failed");
      }
      // Finished while this went on, the removal took the member off again.
      if (
        removed !== undefined &&
        !(await endings.clear(removed)) &&
        removalIn(await endings.between(me, other)) === undefined
      ) {
        const again = await members.add(other, "sh.unset.space.followers", [me]);
        if (!again.ok) return made ? undo(me, other, theirs(again.failure)) : fail(theirs(again.failure));
      }
    }
    // The member is on the list by this follow now, not by the one they ended.
    const left = before.find((each) => each.actor === me && each.action === "unfollow" && each.state === "settling");
    if (left !== undefined && !blocked.value) await endings.clear(left);
    if (!made) return current;
    // The follow is made; the notification is best-effort and must not delay the answer.
    // ast-grep-ignore: no-silent-catch
    void tell(other, "new_follower", me).catch(() => undefined);
    return { ok: true, value: "accepted" };
  }

  /** `key` names the notice, so sending it again changes nothing. */
  const notify = (
    from: Did,
    to: Did,
    kind: "follow-ended" | "follower-removed",
    createdAt = now(),
    key = ports.newKey(),
  ) => foreign.put(from, spaceOf(to, INBOX), NOTICE, key, { $type: NOTICE, subject: to, kind, createdAt });

  /** The member's side of a relationship with `other`: none once either ended it, before the record is gone. */
  async function side(me: Did, other: Did, kind: Kind): Promise<Outcome<State>> {
    // Before the record, which says so itself once this is gone.
    const ended = await endings.between(me, other);
    const held = await own.get(me, SIDE[kind], other);
    if (!held.ok) return fail(held.failure);
    if (held.value === null) return { ok: true, value: "none" };
    if (
      kind === "follow"
        ? followEndedBy(ended, me, other, field(held.value.value, "createdAt"))
        : friendEndedBy(ended, me, other, held.value.value)
    )
      return { ok: true, value: "none" };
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

  const see = async (me: Did, other: Did): Promise<Seen | undefined> => {
    const held = await own.get(me, FOLLOW, other);
    return held.ok ? seenOf(held.value?.value) : undefined;
  };

  /** Whether to stop telling the other person: their inbox refused it, or their server has not answered for a week. */
  const undeliverable = (failure: Failure, askedAt: string): boolean =>
    failure === "failed" || (failure === "pds_unreachable" && Date.parse(now()) - Date.parse(askedAt) > NOTICE_MS);

  /**
   * Brings the records in line with a follow the member ended: off the followers list with `other`'s grant, `other`
   * told, and then the follow itself goes. Where that grant did not take the member off the list, it stands until
   * `other`'s own visit has. A follow another app made since is not ended: the member is not followed through unset
   * until they say which they want.
   */
  async function finishUnfollow(ended: Ended, seen?: Seen): Promise<Outcome<Finished>> {
    const { actor: me, other, askedAt, version } = ended;
    const conflict = async () => {
      await endings.update(ended, { state: "conflict", attempt: null });
      return STANDS;
    };
    const held = await own.get(me, FOLLOW, other);
    if (!held.ok) return fail(held.failure);
    const record = held.value?.value;
    if (madeElsewhere(record, ended, seen)) return conflict();
    const withdrawn = await foreign.remove(me, spaceOf(other, INBOX), FOLLOW_REQUEST, "self");
    if (!withdrawn.ok && !undeliverable(withdrawn.failure, askedAt)) return fail(withdrawn.failure);
    // Nothing to end when it was asked. On a retry an earlier try may have got this far and no further.
    if (held.value === null && seen === null) return DONE;
    const dropped = await members.remove(other, "sh.unset.space.followers", [me]);
    // Where it cannot be delivered, the list is left to say whether it is over.
    const told = await notify(me, other, "follow-ended", askedAt, version);
    if (!told.ok && !undeliverable(told.failure, askedAt)) return fail(told.failure);
    if (held.value !== null) {
      const still = await own.get(me, FOLLOW, other);
      if (!still.ok) return fail(still.failure);
      if (still.value !== null && seenOf(still.value.value) !== seenOf(record)) return conflict();
      const removed = await own.remove(me, FOLLOW, other);
      if (!removed.ok) return fail(removed.failure);
    }
    // An account that does not use unset has no list here, and no visit.
    if (dropped.ok || !(await ports.isMember(other))) return DONE;
    return (await endings.update(ended, { state: "settling", attempt: null })) ? STANDS : fail("failed");
  }

  /** Brings the records in line with a follower the member took off: off the list, and told where that can be done. */
  async function finishRemoveFollower({ actor: me, other, askedAt, version }: Ended): Promise<Outcome<Finished>> {
    const dropped = await members.remove(me, "sh.unset.space.followers", [other]);
    if (!dropped.ok) return fail(dropped.failure);
    const told = await notify(me, other, "follower-removed", askedAt, version);
    return told.ok || undeliverable(told.failure, askedAt) ? DONE : fail(told.failure);
  }

  /** `other` followed again while the member's removal of them was being finished, which took them off once more. */
  async function followedAgain({ actor: me, other, askedAt }: Ended): Promise<Outcome> {
    const unchanged = await watch(me, other);
    const [follow, blocked] = await Promise.all([own.get(other, FOLLOW, me), hasBlocked(me, other)]);
    if (!follow.ok) return fail(theirs(follow.failure));
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value || !madeSince(field(follow.value?.value, "createdAt"), askedAt)) return OK;
    return admit(me, other, unchanged);
  }

  /** Puts `other` on the member's followers list, unless either ended something meanwhile (`unchanged`). */
  async function admit(me: Did, other: Did, unchanged: () => Promise<boolean>): Promise<Outcome> {
    const added = await members.add(me, "sh.unset.space.followers", [other]);
    if (!added.ok) return fail(added.failure);
    if (await unchanged()) return OK;
    const off = await members.remove(me, "sh.unset.space.followers", [other]);
    return fail(off.ok ? "failed" : off.failure);
  }

  return { follow, see, admit, side, notify, finishUnfollow, finishRemoveFollower, followedAgain };
}

/** When `other` last took `me` off or blocked them, of what is unfinished. */
const lastLoss = (ended: readonly Ended[], me: Did, other: Did): string | undefined =>
  ended
    .filter(
      ({ actor, other: about, action }) =>
        actor === other && about === me && (action === "remove_follower" || action === "block"),
    )
    .map(({ askedAt }) => askedAt)
    .sort()
    .at(-1);

export type Follows = ReturnType<typeof createFollows>;
