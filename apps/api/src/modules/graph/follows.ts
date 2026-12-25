// A member's follows: the follow itself, their side of it, ending it and the notices to the other account.
import { inOwnTime } from "../../shared/change-time.ts";
import type { Did } from "../../shared/identity/index.ts";
import { type Context, mayUseUnset, type Watch } from "./context.ts";
import { type Closing, type Ended, type Seen, TO_TELL } from "./contracts.ts";
import {
  blockEnded,
  closedAudiences,
  CONFLICT,
  DONE,
  type Finished,
  followEndedBy,
  followsSince,
  friendEndedBy,
  madeElsewhere,
  madeSince,
  nameText,
  isEnded,
  isSeen,
  seenOf,
  STANDS,
  besides,
} from "./ended.ts";
import { nameIt } from "./handshake.ts";
import { askElsewhere } from "./own-part.ts";
import {
  BLOCK,
  UNREACHED,
  FOLLOW,
  FOLLOW_REQUEST,
  DELIVERY,
  INBOX,
  MUTE,
  NOTICE,
  OK,
  SIDE,
  fail,
  field,
  followEvent,
  spaceOf,
  stateOf,
  theirs,
  type Outcome,
  type State,
  type Access,
  type Relationship,
  type Kind,
  type Failure,
} from "./types.ts";

const FOLLOWERS = "sh.unset.space.followers";
/** Noted with an unfollow whose follow was only found while finishing it: it is gone, and `other` still to be told. */
const UNTOLD = TO_TELL.unfollow;
/** How long a removal goes on telling someone whose server does not answer. Who is let in never rests on it. */
export const NOTICE_MS = 7 * 24 * 60 * 60 * 1_000;

export function createFollows({
  ports,
  own,
  foreign,
  members,
  takeOff,
  ended: endings,
  now,
  tell,
  blocked: hasBlocked,
  watch,
  admit,
  admitFollower,
}: Context) {
  /** Takes back the follow `made` whose listing failed, and no other; a failure to take it back is the one answered. */
  async function undo(me: Did, other: Did, made: string, failure: Failure): Promise<Outcome<State>> {
    const held = await own.get(me, FOLLOW, other);
    if (!held.ok) return fail(held.failure);
    if (field(held.value?.value, "createdAt") !== made) return fail(failure);
    const undone = await own.remove(me, FOLLOW, other);
    return fail(undone.ok ? failure : undone.failure);
  }

  /**
   * A follow, made at once on both sides, unless the member blocked `other`. When `other` blocked the member only the
   * member's side is made, so the block is never revealed; it lets them in nowhere, after an unblock either. An earlier
   * removal by `other` that is not finished is over with it: anyone may follow again. One asked for since (`watching`)
   * wins. `sync` brings the member's side up to date with what `other` left.
   */
  async function follow(
    me: Did,
    other: Did,
    sync: (me: Did, other: Did) => Promise<Outcome<unknown>>,
    watching: Watch,
  ): Promise<Outcome<State>> {
    const shut = await hasBlocked(me, other);
    if (!shut.ok) return fail(shut.failure);
    if (shut.value) return fail("blocked");
    // Nobody is told which: someone away has no page here either.
    if (!(await ports.active(other))) return fail("inbox_missing");
    const profile = await ports.hasProfile(other);
    if (profile !== "yes") return fail(profile === "no" ? "inbox_missing" : "pds_unreachable");
    const removalIn = (ended: readonly Closing[]) =>
      ended.filter(isEnded).find((each) => each.actor === other && each.action === "remove_follower");
    const before = await endings.between(me, other);
    const [lost, removed] = [lastLoss(before, me, other), removalIn(before)];
    const [blocked, held] = await Promise.all([hasBlocked(other, me), side(me, other, "follow", watching.settles)]);
    if (!blocked.ok) return fail(theirs(blocked.failure));
    if (!held.ok) return held;
    let current = held;
    if (held.value === "accepted") {
      // `other` may have ended this one in a notice not read yet, which would then end the new one with it.
      const synced = await sync(me, other);
      if (!synced.ok) return synced;
      const left = await side(me, other, "follow", watching.settles);
      if (!left.ok) return left;
      current = left;
    }
    let made: string | undefined;
    if (current.value !== "accepted") {
      const at = now();
      // Later than the removal or block, whichever clock is behind, or it would count as the follow that ended.
      made = lost === undefined || madeSince(at, lost) ? at : new Date(Date.parse(lost) + 1).toISOString();
      const kept = await own.put(me, FOLLOW, other, {
        $type: FOLLOW,
        subject: other,
        state: "accepted",
        createdAt: made,
      });
      if (!kept.ok) return fail(kept.failure);
    }
    const refused = (failure: Failure) =>
      made === undefined ? fail(theirs(failure)) : undo(me, other, made, theirs(failure));
    // Following already, there is nothing to add that something ended meanwhile would have to take back.
    const there = made === undefined ? await members.list(other, FOLLOWERS) : undefined;
    // Anyone else is answered by whether that list could be read or changed, and so is someone it stays closed to: taking
    // them off it asks the same of its server as putting them on.
    if (blocked.value && there?.ok !== true) {
      const reached = await takeOff(other, [FOLLOWERS], [me]);
      if (!reached.ok) return refused(reached.failure);
    }
    let told: (() => Promise<unknown>) | undefined;
    if (!blocked.value && !(there?.ok === true && there.value.includes(me))) {
      const admitted = await admitFollower(other, me, watching, made);
      if (admitted.ok) told = admitted.value;
      // A block made while this follow was on its way counts, and is not revealed: read it again.
      const since = await hasBlocked(other, me);
      if (since.ok && since.value) {
        // Still on it, the graph job looks at the list again.
        if (admitted.ok && !(await takeOff(other, [FOLLOWERS], [me])).ok) told = undefined;
      } else if (!admitted.ok) return refused(admitted.failure);
      else if (!since.ok) {
        await takeOff(other, [FOLLOWERS], [me]);
        return refused(since.failure);
      } else if (
        // Finished while this went on, the removal took the member off again.
        removed !== undefined &&
        !(await endings.clear(removed)) &&
        removalIn(await endings.between(me, other)) === undefined
      ) {
        await told?.();
        const again = await admitFollower(other, me, watching, made);
        if (!again.ok) return refused(again.failure);
        told = again.value;
      }
    }
    // The member is on the list by this follow now, not by the one they ended.
    const left = before
      .filter(isEnded)
      .find((each) => each.actor === me && each.action === "unfollow" && each.state === "settling");
    if (left !== undefined && !blocked.value) await endings.clear(left);
    if (made === undefined) return current;
    const event = followEvent(me, other, made);
    // The follow is made; the notification must not delay the answer, nor end with the request. One cut off here, or that
    // cannot be sent now, is sent by the visit that `told` takes back.
    // ast-grep-ignore: no-silent-catch
    void inOwnTime(async () => {
      const said = await tell(other, "new_follower", me, event, { kept: told !== undefined });
      if (said !== "not_now") await told?.();
    }).catch(() => undefined);
    return { ok: true, value: "accepted" };
  }

  type NoticeKind = "follow-ended" | "follower-removed";
  /**
   * Keeps with the member's own records whom a notice goes to. It outlives the notice: once the follow is gone, nothing
   * else says whose inbox to clear when the member deletes what unset saved (../account/erasure.ts).
   */
  const keepDelivery = (from: Did, to: Did, kind: NoticeKind, createdAt: string, key: string) =>
    own.put(from, DELIVERY, key, { $type: DELIVERY, subject: to, kind, createdAt });
  const leave = (from: Did, to: Did, kind: NoticeKind, createdAt: string, key: string) =>
    askElsewhere(
      () => foreign.put(from, spaceOf(to, INBOX), NOTICE, key, { $type: NOTICE, subject: to, kind, createdAt }),
      UNREACHED,
    );

  /**
   * The member's side of a relationship with `other`: none once either ended it, before the record is gone; besides what
   * the decision under way `settles`.
   */
  async function side(me: Did, other: Did, kind: Kind, settles?: Ended): Promise<Outcome<State>> {
    // Before the record, which says so itself once this is gone.
    const ended = besides(await endings.between(me, other), settles);
    const held = await own.get(me, SIDE[kind], other);
    return held.ok ? { ok: true, value: sideIn(ended, me, other, kind, held.value) } : fail(held.failure);
  }

  /** `side` for one kind, by what the two had `ended` and the record then `held`. */
  function sideIn(ended: readonly Closing[], me: Did, other: Did, kind: Kind, held: { value: unknown } | null): State {
    if (held === null) return "none";
    if (kind === "follow")
      return followEndedBy(ended, me, other, field(held.value, "createdAt")) ? "none" : stateOf(held.value);
    if (friendEndedBy(ended, me, other, held.value)) return "none";
    const state = field(held.value, "state");
    if (state === "ended") return "none";
    return state === "accepted" ? "accepted" : "pending";
  }

  /**
   * What `viewer`'s own records let them read of `owner`: the audiences that something ended keeps from them
   * (`closedAudiences`), and both their sides as `side` answers each. What ended is read once, before the records.
   */
  async function access(viewer: Did, owner: Did): Promise<Outcome<Access>> {
    const ended = await endings.between(viewer, owner);
    const held = await own.getAll(viewer, [
      [SIDE.follow, owner],
      [SIDE.friend, owner],
    ]);
    const closed = closedAudiences(ended, owner, viewer);
    if (!held.ok) return { ok: true, value: { closed, sides: fail(held.failure) } };
    const [follow = null, friend = null] = held.value;
    return {
      ok: true,
      value: {
        closed,
        sides: {
          ok: true,
          value: {
            follow: sideIn(ended, viewer, owner, "follow", follow),
            friend: sideIn(ended, viewer, owner, "friend", friend),
          },
        },
      },
    };
  }

  /** Both of the member's sides with `other`, and whether they blocked and muted them, from one look at their records. */
  async function relationship(me: Did, other: Did): Promise<Outcome<Relationship>> {
    // Before the records, which say so themselves once this is gone.
    const ended = await endings.between(me, other);
    const held = await own.getAll(me, [
      [SIDE.follow, other],
      [SIDE.friend, other],
      [BLOCK, other],
      [MUTE, other],
    ]);
    if (!held.ok) return fail(held.failure);
    const [follow = null, friend = null, block = null, mute = null] = held.value;
    const side = sideIn(ended, me, other, "friend", friend);
    const friendship = side === "none" ? undefined : nameText(nameIt(friend?.value, me));
    return {
      ok: true,
      value: {
        follow: sideIn(ended, me, other, "follow", follow),
        friend: side,
        ...(friendship === undefined ? {} : { friendship }),
        blocked: blockEnded(ended, me, other) || block !== null,
        muted: mute !== null,
      },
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
   * Brings the records in line with a follow the member ended: the follow itself goes, the member goes off the followers
   * list with `other`'s grant, and `other` is told. Where that grant did not take the member off the list, it stands until
   * `other`'s own visit has. A follow another app made since is not ended: the member is not followed through unset
   * until they say which they want.
   *
   * A private space that is open to others takes no note of whom to tell. The follow goes all the same, and `other` is
   * told once the note is there.
   */
  async function finishUnfollow(ended: Ended, off: () => Promise<Outcome>): Promise<Outcome<Finished>> {
    const { actor: me, other, askedAt, version, attempt } = ended;
    const conflict = async () => {
      await endings.update(ended, { state: "conflict", attempt: null });
      return CONFLICT;
    };
    // A follow that is still on its way is refused from here on, so none comes after this found nothing to end.
    const settled = await own.refuseLate(me);
    if (!settled.ok) return fail(settled.failure);
    const held = await own.get(me, FOLLOW, other);
    if (!held.ok) return fail(held.failure);
    if (madeElsewhere(held.value?.value, ended)) return conflict();
    // Nothing to end when it was asked. Unread, or asked for before, an earlier try may have got this far and no further.
    const nothing = held.value === null && ended.record === null && attempt !== UNTOLD;
    const kept = nothing ? OK : await keepDelivery(me, other, "follow-ended", askedAt, version);
    const withdraw = () =>
      askElsewhere(() => foreign.remove(me, spaceOf(other, INBOX), FOLLOW_REQUEST, "self"), UNREACHED);
    if (held.value !== null) {
      // Not noted, a try cut off after the delete would find nothing to end, and the next one would tell nobody.
      if (ended.record === null) await endings.tellLater(ended);
      // Read again, since another app may have written a newer one meanwhile. A space's delete takes no condition on
      // PDS 0.6.0, so one made between this read and the delete goes with it.
      const still = await own.get(me, FOLLOW, other);
      if (!still.ok) return fail(still.failure);
      // Gone by itself, it needs no delete, which could only take away a newer one.
      if (still.value !== null) {
        if (!isSeen(still.value.value, seenOf(held.value.value))) return conflict();
        // Without the note, the follow alone says whose inbox to clear, so it stays until nothing of it lies there.
        const cleared = kept.ok ? OK : await withdraw();
        if (!cleared.ok && !undeliverable(cleared.failure, askedAt)) return fail(cleared.failure);
        const removed = await own.remove(me, FOLLOW, other);
        if (!removed.ok) return fail(removed.failure);
      }
    }
    const dropped = nothing ? OK : await off();
    const withdrawn = await withdraw();
    if (!withdrawn.ok && !undeliverable(withdrawn.failure, askedAt)) return fail(withdrawn.failure);
    if (nothing) return DONE;
    if (!kept.ok) return fail(kept.failure);
    // Where it cannot be delivered, the list is left to say whether it is over.
    const told = await leave(me, other, "follow-ended", askedAt, version);
    if (!told.ok && !undeliverable(told.failure, askedAt)) return fail(told.failure);
    // `other` was just told it is over, so one that another app made meanwhile waits for the member's word.
    const made = await own.get(me, FOLLOW, other);
    if (!made.ok) return fail(made.failure);
    if (made.value !== null) return conflict();
    // An account that never used unset has no list here, and no visit.
    if (dropped.ok || !(await mayUseUnset(ports, other))) return DONE;
    return (await endings.update(ended, { state: "settling", attempt: null })) ? STANDS : fail("failed");
  }

  /** Brings the records in line with a follower the member took off: off the list, and told where that can be done. */
  async function finishRemoveFollower(ended: Ended, off: () => Promise<Outcome>): Promise<Outcome<Finished>> {
    const dropped = await off();
    return dropped.ok ? tellTakenOff(ended) : dropped;
  }

  /** Tells `other`, who is off the member's followers, until they know or nothing is left to try. */
  async function tellTakenOff({ actor: me, other, askedAt, version }: Ended): Promise<Outcome<Finished>> {
    const kept = await keepDelivery(me, other, "follower-removed", askedAt, version);
    if (!kept.ok) return fail(kept.failure);
    // `version` names the notice, so sending it again changes nothing.
    const told = await leave(me, other, "follower-removed", askedAt, version);
    return told.ok || undeliverable(told.failure, askedAt) ? DONE : fail(told.failure);
  }

  /** Takes the member off the followers of `other`, with `other`'s grant. */
  const leaveFollowers = ({ actor: me, other }: Ended): Promise<Outcome> =>
    askElsewhere(() => takeOff(other, [FOLLOWERS], [me]), UNREACHED);

  /** `other` followed again while the member's removal of them was being finished, which took them off once more. */
  async function followedAgain({ actor: me, other, askedAt }: Ended): Promise<Outcome> {
    const watching = await watch(me, other);
    const [follow, blocked] = await Promise.all([own.get(other, FOLLOW, me), hasBlocked(me, other)]);
    if (!follow.ok) return fail(theirs(follow.failure));
    if (!blocked.ok) return fail(blocked.failure);
    if (blocked.value || !followsSince(follow.value?.value, askedAt)) return OK;
    return admit(me, other, FOLLOWERS, watching);
  }

  return {
    follow,
    see,
    side,
    access,
    relationship,
    tellTakenOff,
    undeliverable,
    leaveFollowers,
    finishUnfollow,
    finishRemoveFollower,
    followedAgain,
  };
}

/** When `other` last took `me` off or blocked them, of what is unfinished. */
const lastLoss = (ended: readonly Closing[], me: Did, other: Did): string | undefined =>
  ended
    .filter(isEnded)
    .filter(
      ({ actor, other: about, action }) =>
        actor === other && about === me && (action === "remove_follower" || action === "block"),
    )
    .map(({ askedAt }) => askedAt)
    .sort()
    .at(-1);

export type Follows = ReturnType<typeof createFollows>;
