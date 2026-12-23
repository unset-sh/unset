// Finishing what a member ended (./ended.ts): the records are brought to say it too, and only then is it forgotten. The
// request that asked tries at once, and the graph job goes on after a failure. Both hold the member's lock.
import { within } from "../../utils/within.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Context } from "./context.ts";
import type { Ended, EndedAction, Seen } from "./contracts.ts";
import { type Finished, isEnded } from "./ended.ts";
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
  /** Brings the records of `ended.other` in line, in their own visit; the row goes once that is done. */
  readonly settle?: (ended: Ended) => Promise<Outcome>;
  /** The other person did what they may do again while it was being finished, so what that gave them is put back. */
  readonly overtaken?: (ended: Ended) => Promise<Outcome>;
};

export function createRemovals({ ended, now }: Context, finishers: Readonly<Record<EndedAction, Finisher>>) {
  const standing = async ({ actor, other, action }: Pick<Ended, "actor" | "other" | "action">) =>
    (await ended.between(actor, other)).filter(isEnded).find((each) => each.actor === actor && each.action === action);

  /** Finishes `each` and forgets it, unless it was asked for again meanwhile, which is not finished then. */
  async function finish(each: Ended): Promise<Outcome> {
    const { finish: bring, overtaken } = finishers[each.action];
    const done = await bring(each);
    if (!done.ok) return done;
    if (done.value === "stands" || (await ended.clear(each))) return OK;
    if ((await standing(each)) !== undefined) return fail("failed");
    return overtaken === undefined ? OK : overtaken(each);
  }

  /** Everything `me` ended and is not finished; one that fails does not hold up the others. */
  async function finishAll(me: Did): Promise<Outcome> {
    let result: Outcome = OK;
    for (const each of (await ended.of(me)).filter(isEnded)) {
      if (each.actor !== me || each.state !== "pending") continue;
      const done = await finish(each);
      if (!done.ok) result = done;
    }
    return result;
  }

  /** Brings `me`'s own records in line with what others ended with them and have finished on their side. */
  async function settleAll(me: Did): Promise<Outcome> {
    let result: Outcome = OK;
    for (const each of (await ended.of(me)).filter(isEnded)) {
      if (each.other !== me || each.state !== "settling") continue;
      const done = (await finishers[each.action].settle?.(each)) ?? OK;
      if (done.ok) await ended.clear(each);
      else result = done;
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
    return left?.state !== "conflict" || (await ended.clear(left)) ? OK : fail("failed");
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

  /** Finishes what `begin` recorded, within `locked`. */
  async function complete(begun: Begun, me: Did, locked: Locked): Promise<Outcome<Removed>> {
    const done = await locked(async () => {
      let result: Outcome = OK;
      for (const each of begun.ended) {
        const held = begun.kept ? await standing(each) : each;
        if (held?.version !== each.version) continue;
        const done = begun.kept ? await finish(held) : await finishers[each.action].finish(held);
        if (!done.ok) result = done;
        if (!done.ok && (done.failure === "pds_unreachable" || grantGone(done.failure))) break;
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
