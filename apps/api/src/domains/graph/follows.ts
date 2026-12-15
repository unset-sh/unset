// A member's follows: the follow itself, their side of it, ending it, answering a request and the notices to the other account.
import type { Did } from "../identity/index.ts";
import type { Context } from "./context.ts";
import {
  ANSWER,
  BLOCK,
  FOLLOW,
  FOLLOW_REQUEST,
  INBOX,
  NOTICE,
  OK,
  SIDE,
  ANNOUNCED,
  fail,
  field,
  grantGone,
  spaceOf,
  stateOf,
  theirs,
  type NoticeKind,
  type Outcome,
  type State,
  type Kind,
  type Failure,
} from "./types.ts";

export function createFollows({ ports, own, foreign, members, now, tell }: Context) {
  /** Takes back a follow whose listing failed; a failure to take it back is the one answered. */
  async function undo(me: Did, other: Did, failure: Failure): Promise<Outcome<State>> {
    const undone = await own.remove(me, FOLLOW, other);
    return fail(undone.ok ? failure : undone.failure);
  }

  /**
   * A follow, made at once on both sides. When `other` blocked the member only the member's side is made, so the
   * block is never revealed; `unblock` adds them to the followers then.
   */
  async function follow(me: Did, other: Did): Promise<Outcome<State>> {
    if (!(await ports.isMember(other))) return fail("inbox_missing");
    const [blocked, current] = await Promise.all([own.get(other, BLOCK, me), side(me, other, "follow")]);
    if (!blocked.ok) return fail(theirs(blocked.failure));
    if (!current.ok) return current;
    const made = current.value !== "accepted";
    if (made) {
      const kept = await own.put(me, FOLLOW, other, {
        $type: FOLLOW,
        subject: other,
        state: "accepted",
        createdAt: now(),
      });
      if (!kept.ok) return fail(kept.failure);
    }
    if (blocked.value === null) {
      const admitted = await members.add(other, "sh.unset.space.followers", [me]);
      if (!admitted.ok) return made ? undo(me, other, theirs(admitted.failure)) : fail(theirs(admitted.failure));
      // A block made while this follow was on its way removed the member before the add landed: read it again.
      const since = await own.get(other, BLOCK, me);
      if (!since.ok || since.value !== null) await members.remove(other, "sh.unset.space.followers", [me]);
      if (!since.ok) return made ? undo(me, other, theirs(since.failure)) : fail(theirs(since.failure));
    }
    if (!made) return current;
    // The follow is made; the notification is best-effort and must not delay the answer.
    // ast-grep-ignore: no-silent-catch
    void tell(other, "new_follower", me).catch(() => undefined);
    return { ok: true, value: "accepted" };
  }

  const notify = async (from: Did, to: Did, kind: NoticeKind) => {
    const left = await foreign.put(from, spaceOf(to, INBOX), NOTICE, ports.newKey(), {
      $type: NOTICE,
      subject: to,
      kind,
      createdAt: now(),
    });
    if (left.ok && (kind === "follow-accepted" || kind === "friend-accepted")) await tell(to, ANNOUNCED[kind], from);
    return left;
  };

  /** The member's side of a relationship with `other`. */
  async function side(me: Did, other: Did, kind: Kind): Promise<Outcome<State>> {
    const held = await own.get(me, SIDE[kind], other);
    if (!held.ok) return fail(held.failure);
    if (held.value === null) return { ok: true, value: "none" };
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

  /** Ends a follow the member made, telling the other account when it had accepted. */
  async function end(me: Did, other: Did): Promise<Outcome> {
    const current = await side(me, other, "follow");
    if (!current.ok) return current;
    if (current.value === "accepted") {
      // Off the followers list at once, with `other`'s grant; the notice keeps any other app in step. With that grant
      // gone, the follow still ends on the member's side.
      const dropped = await members.remove(other, "sh.unset.space.followers", [me]);
      if (!dropped.ok && !grantGone(dropped.failure)) return fail(dropped.failure);
    }

    const withdrawn = await foreign.remove(me, spaceOf(other, INBOX), FOLLOW_REQUEST, "self");
    if (!withdrawn.ok && withdrawn.failure !== "failed") return fail(withdrawn.failure);
    if (current.value === "accepted") {
      const told = await notify(me, other, "follow-ended");
      if (!told.ok) return fail(told.failure);
    }
    const removed = await own.remove(me, FOLLOW, other);
    return removed.ok ? OK : fail(removed.failure);
  }

  /** Answers a follow request the member received: approving admits the asker to the followers and tells them. */
  async function answer(me: Did, other: Did, approved: boolean): Promise<Outcome> {
    const answered = await own.put(me, ANSWER, `follow:${other}`, {
      $type: ANSWER,
      subject: other,
      kind: "follow",
      answer: approved ? "approved" : "denied",
      createdAt: now(),
    });
    if (!answered.ok) return fail(answered.failure);
    if (!approved) return OK;
    const admitted = await members.add(me, "sh.unset.space.followers", [other]);
    if (!admitted.ok) return fail(admitted.failure);
    const told = await notify(me, other, "follow-accepted");
    return told.ok ? OK : fail(told.failure);
  }

  /** Stops `other` following the member, and tells them. */
  async function removeFollower(me: Did, other: Did): Promise<Outcome> {
    const dropped = await members.remove(me, "sh.unset.space.followers", [other]);
    if (!dropped.ok) return fail(dropped.failure);
    const told = await notify(me, other, "follower-removed");
    return told.ok ? OK : fail(told.failure);
  }

  return { follow, side, notify, end, answer, removeFollower };
}

export type Follows = ReturnType<typeof createFollows>;
