// A member's follows: the follow itself, their side of it, ending it and the notices to the other account.
import type { Did } from "../identity/index.ts";
import type { Context } from "./context.ts";
import { DONE, type Ended, type Finished, followEndedBy, friendEndedBy, madeSince, STANDS } from "./ended.ts";
import {
  FOLLOW,
  FOLLOW_REQUEST,
  INBOX,
  NOTICE,
  OK,
  SIDE,
  fail,
  field,
  grantGone,
  spaceOf,
  stateOf,
  theirs,
  type Outcome,
  type State,
  type Kind,
  type Failure,
} from "./types.ts";

export function createFollows({
  ports,
  own,
  foreign,
  members,
  ended: endings,
  now,
  tell,
  blocked: hasBlocked,
}: Context) {
  /** Takes back a follow whose listing failed; a failure to take it back is the one answered. */
  async function undo(me: Did, other: Did, failure: Failure): Promise<Outcome<State>> {
    const undone = await own.remove(me, FOLLOW, other);
    return fail(undone.ok ? failure : undone.failure);
  }

  /**
   * A follow, made at once on both sides. When `other` blocked the member only the member's side is made, so the
   * block is never revealed; `unblock` adds them to the followers then. An earlier removal by `other` that is not
   * finished is over with it: anyone may follow again. `sync` brings the member's side up to date with what `other` left.
   */
  async function follow(
    me: Did,
    other: Did,
    sync: (me: Did, other: Did) => Promise<Outcome<unknown>>,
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
    if (!blocked.value) {
      const admitted = await members.add(other, "sh.unset.space.followers", [me]);
      if (!admitted.ok) return made ? undo(me, other, theirs(admitted.failure)) : fail(theirs(admitted.failure));
      // A block made while this follow was on its way removed the member before the add landed: read it again.
      const since = await hasBlocked(other, me);
      if (!since.ok || since.value) await members.remove(other, "sh.unset.space.followers", [me]);
      if (!since.ok) return made ? undo(me, other, theirs(since.failure)) : fail(theirs(since.failure));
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

  /**
   * Brings the records in line with a follow the member ended: off the followers list with `other`'s grant, or `other`
   * told, whose own visit then does it, and then the follow itself goes. A follow made since, which on a retry another
   * app must have done (`first` is the request itself), is not ended: the member is not followed through unset until
   * they say which they want.
   */
  async function finishUnfollow(ended: Ended, first: boolean): Promise<Outcome<Finished>> {
    const { actor: me, other, askedAt, version } = ended;
    const held = await own.get(me, FOLLOW, other);
    if (!held.ok) return fail(held.failure);
    const record = held.value?.value;
    if (!first && madeSince(field(record, "createdAt"), askedAt)) {
      await endings.update(ended, { state: "conflict", attempt: null });
      return STANDS;
    }
    const withdrawn = await foreign.remove(me, spaceOf(other, INBOX), FOLLOW_REQUEST, "self");
    if (!withdrawn.ok && withdrawn.failure !== "failed") return fail(withdrawn.failure);
    if (held.value === null) return DONE;
    if (stateOf(record) === "accepted") {
      const dropped = await members.remove(other, "sh.unset.space.followers", [me]);
      const told = await notify(me, other, "follow-ended", askedAt, version);
      if (!told.ok && told.failure === "pds_unreachable") return fail(told.failure);
      // Told, their side follows by itself, unless their server only said no. An account that blocked the member takes
      // no notice from them, and has them off its list.
      const left = dropped.ok || grantGone(dropped.failure) || (told.ok && dropped.failure === "pds_unreachable");
      if (!left) return fail(dropped.failure);
    }
    const removed = await own.remove(me, FOLLOW, other);
    return removed.ok ? DONE : fail(removed.failure);
  }

  /** Brings the records in line with a follower the member took off: off the list, and told. */
  async function finishRemoveFollower({ actor: me, other, askedAt, version }: Ended): Promise<Outcome<Finished>> {
    const dropped = await members.remove(me, "sh.unset.space.followers", [other]);
    if (!dropped.ok) return fail(dropped.failure);
    const told = await notify(me, other, "follower-removed", askedAt, version);
    return told.ok ? DONE : fail(told.failure);
  }

  /** `other` followed again while the member's removal of them was being finished, which took them off once more. */
  async function followedAgain({ actor: me, other, askedAt }: Ended): Promise<Outcome> {
    const [follow, blocked] = await Promise.all([own.get(other, FOLLOW, me), hasBlocked(me, other)]);
    if (!follow.ok) return fail(theirs(follow.failure));
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value || !madeSince(field(follow.value?.value, "createdAt"), askedAt)) return OK;
    const added = await members.add(me, "sh.unset.space.followers", [other]);
    return added.ok ? OK : fail(added.failure);
  }

  return { follow, side, notify, finishUnfollow, finishRemoveFollower, followedAgain };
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
