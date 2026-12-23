// Finishing what a member ended (./ended.ts): the records are brought to say it too, and only then is it forgotten. The
// request that asked tries at once, and the graph job goes on after a failure. Both hold the member's lock.
import { within } from "../../utils/within.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Context } from "./context.ts";
import type { Ended, EndedAction, Seen } from "./contracts.ts";
import { DONE, type Finished, isEnded } from "./ended.ts";
import type { Away } from "./place.ts";
import { fail, grantGone, OK, type Outcome } from "./types.ts";

/** How long an ask waits to read which record it is about. */
const MEANT_PATIENCE_MS = 2_000;

/** `waiting`: nobody gets in any more, and a data server is still to be told. */
export type Removed = { readonly waiting: boolean };

type Finisher = {
  /**
   * Brings the records in line with `ended`. Safe to repeat. The record the member meant is ended whatever its time
   * says; another one is another app's.
   */
  readonly finish: (ended: Ended) => Promise<Outcome<Finished>>;
  /** Names the record the member means, before it is recorded that they ended it. */
  readonly see?: (me: Did, other: Did) => Promise<Seen | undefined>;
  /**
   * What it changes besides the records, asked once everything is off the lists, and again until it is done. Letting the
   * other person in again undoes it, so that does not wait for it.
   */
  readonly last?: (ended: Ended) => Promise<Outcome>;
  /** Brings the records of `ended.other` in line, in their own visit; the row goes once that is done. */
  readonly settle?: (ended: Ended, away: Away) => Promise<Outcome<Finished>>;
  /** The other person did what they may do again while it was being finished, so what that gave them is put back. */
  readonly overtaken?: (ended: Ended) => Promise<Outcome>;
};

/** The `attempt` of one whose records are done, and whose `last` is not. */
const LAST = "last";

export function createRemovals({ ended, now }: Context, finishers: Readonly<Record<EndedAction, Finisher>>) {
  const standing = async ({ actor, other, action }: Pick<Ended, "actor" | "other" | "action">) =>
    (await ended.between(actor, other)).filter(isEnded).find((each) => each.actor === actor && each.action === action);

  /**
   * Brings the records in line with `each` and forgets it, unless `finishLast` has to follow or it was asked for again
   * meanwhile, which is not finished then.
   */
  async function finish(each: Ended): Promise<Outcome> {
    const { finish: bring, last, overtaken } = finishers[each.action];
    if (last !== undefined && each.attempt === LAST) return OK;
    const done = await bring(each);
    if (!done.ok) return done;
    if (last !== undefined)
      return (await ended.update(each, { state: "pending", attempt: LAST })) ? OK : fail("failed");
    if (done.value === "stands" || (await ended.clear(each))) return OK;
    if ((await standing(each)) !== undefined) return fail("failed");
    return overtaken === undefined ? OK : overtaken(each);
  }

  /** The `last` of `each`, whether or not its records are done; both done, it is forgotten. */
  async function finishLast(each: Ended): Promise<Outcome> {
    const done = (await finishers[each.action].last?.(each)) ?? OK;
    if (!done.ok) return done;
    const held = await standing(each);
    if (held?.version !== each.version || held.attempt !== LAST) return OK;
    return (await ended.clear(held)) ? OK : fail("failed");
  }

  /** Everything `me` ended and is not finished; one that fails does not hold up the others. */
  async function finishAll(me: Did): Promise<Outcome> {
    let result: Outcome = OK;
    for (const each of (await ended.of(me)).filter(isEnded)) {
      if (each.actor !== me || each.state !== "pending") continue;
      for (const step of [finish, finishLast]) {
        const done = await step(each);
        if (!done.ok) result = done;
      }
    }
    return result;
  }

  /** Brings `me`'s own records in line with what others ended with them and have finished on their side. */
  async function settleAll(me: Did, away: Away): Promise<Outcome> {
    let result: Outcome = OK;
    for (const each of (await ended.of(me)).filter(isEnded)) {
      if (each.other !== me || each.state !== "settling") continue;
      const done = (await finishers[each.action].settle?.(each, away)) ?? DONE;
      if (!done.ok) result = done;
      else if (done.value === "done") await ended.clear(each);
    }
    return result;
  }

  /**
   * Before `me` lets `other` in again: finishes what they ended before. One that only waits for the member to say what
   * they want is answered by this.
   */
  async function finishFirst(me: Did, other: Did, action: EndedAction): Promise<Outcome> {
    const held = await standing({ actor: me, other, action });
    if (held === undefined) return OK;
    if (held.state === "settling") return OK;
    if (held.state === "pending") {
      const done = await finish(held);
      if (!done.ok) return done;
    }
    const left = await standing(held);
    if (left === undefined || (left.state !== "conflict" && left.attempt !== LAST)) return OK;
    return (await ended.clear(left)) ? OK : fail("failed");
  }

  type Begun = NonNullable<Awaited<ReturnType<typeof ended.begin>>>;
  type Locked = (work: (me: Did) => Promise<Outcome>) => (me: Did) => Promise<Outcome>;

  /**
   * Records that `me` ends each of `actions` with `other`. Null when that failed, or either ended something after
   * `since`, when given: what was asked for later holds then.
   */
  async function begin(actions: readonly EndedAction[], me: Did, other: Did, since?: string): Promise<Begun | null> {
    const askedAt = now();
    // Unread, only what is older than the ask counts as meant.
    const see = async (action: EndedAction) =>
      // ast-grep-ignore: no-silent-catch
      [action, await finishers[action].see?.(me, other).catch(() => undefined)] as const;
    const meant = await within(Promise.all(actions.map(see)), MEANT_PATIENCE_MS, []);
    const ask = { actor: me, other, actions, askedAt, records: Object.fromEntries(meant) };
    return ended.begin(since === undefined ? ask : { ...ask, since }).catch(() => null);
  }

  /** Finishes what `begin` recorded, within `locked`; without `last` when the caller is about to undo that. */
  async function complete(begun: Begun, me: Did, locked: Locked, last = true): Promise<Outcome<Removed>> {
    const done = await locked(async () => {
      let result: Outcome = OK;
      for (const each of begun.ended) {
        const held = begun.kept ? await standing(each) : each;
        if (held?.version !== each.version) continue;
        const done = begun.kept ? await finish(held) : await finishers[each.action].finish(held);
        if (!done.ok) result = done;
        if (!done.ok && (done.failure === "pds_unreachable" || grantGone(done.failure))) break;
      }
      for (const each of last ? begun.ended : []) {
        // Not once the member took it back, or asked anew, meanwhile.
        if (begun.kept && (await standing(each))?.version !== each.version) continue;
        const done = await finishLast(each);
        if (!done.ok && result.ok) result = done;
      }
      return result;
    })(me);
    // With no row nothing finishes it later.
    if (!done.ok) return grantGone(done.failure) || !begun.kept ? done : { ok: true, value: { waiting: true } };
    // The port logs its own failure; the visit then finds nothing left to do.
    // ast-grep-ignore: no-silent-catch
    await begun.finished().catch(() => undefined);
    return { ok: true, value: { waiting: false } };
  }

  /**
   * Ends each of `actions` between `me` and `other`: recorded first, all at once, which waits for no lock and for the
   * member's data server only a moment, to name what they mean, then finished within `locked`. When only that fails the
   * member is told it is waiting, unless they have to sign in again for it. A server that is away is asked once: the
   * graph job goes on with the rest.
   */
  const remove =
    (actions: readonly EndedAction[], locked: Locked) =>
    async (me: Did, other: Did): Promise<Outcome<Removed>> => {
      if (me === other) return fail("self");
      const begun = await begin(actions, me, other);
      return begun === null ? fail("failed") : complete(begun, me, locked);
    };

  return { finishAll, settleAll, finishFirst, begin, complete, remove };
}
