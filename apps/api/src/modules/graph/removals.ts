// Finishing what a member ended (./ended.ts): the records are brought to say it too, and only then is it forgotten. The
// request that asked tries at once, and the graph job goes on after a failure. Both hold the member's lock.
import { within } from "../../utils/within.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Context } from "./context.ts";
import { type Ended, type EndedAction, RECORDS_DONE, type Seen } from "./contracts.ts";
import { DONE, type Finished, isEnded } from "./ended.ts";
import type { Away } from "./place.ts";
import { isLeftForLater, ownPart } from "./own-part.ts";
import { type Failure, fail, grantGone, OK, type Outcome, UNREACHED } from "./types.ts";

/** How long an ask waits to read which record it is about. */
export const MEANT_PATIENCE_MS = 2_000;

/** `waiting`: nobody gets in any more, and a data server is still to be told, or has another record by now. */
export type Removed = { readonly waiting: boolean };

/** What a member ended, recorded and still to be finished. */
export type Begun = NonNullable<Awaited<ReturnType<Context["ended"]["begin"]>>>;

type Finisher = {
  /** Takes whoever loses access off each list there is, one failing or not. */
  readonly off: (ended: Ended) => Promise<Outcome>;
  /**
   * Brings the records in line with `ended`, with `off` at its place in that: it is run once, and after a failure in any
   * case. Safe to repeat. The record the member meant is ended whatever its time
   * says; another one is another app's.
   */
  readonly finish: (ended: Ended, off: () => Promise<Outcome>) => Promise<Outcome<Finished>>;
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

export function createRemovals({ ended, now }: Context, finishers: Readonly<Record<EndedAction, Finisher>>) {
  const standing = async ({ actor, other, action }: Pick<Ended, "actor" | "other" | "action">) =>
    (await ended.between(actor, other)).filter(isEnded).find((each) => each.actor === actor && each.action === action);

  /** One that throws, as Postgres may at what another person wrote, is one that failed. */
  const attempted = <T>(work: Promise<Outcome<T>>): Promise<Outcome<T>> => work.catch(() => fail("failed"));

  /** Brings the records in line with `each`. Wherever that stops, whoever loses access is off the lists that can be reached. */
  async function bringRecords(each: Ended): Promise<Outcome<Finished>> {
    const { off, finish: bring } = finishers[each.action];
    let tried: Promise<Outcome> | undefined;
    const once = () => (tried ??= attempted(off(each)));
    let done: Outcome<Finished> | undefined;
    try {
      done = await bring(each, once);
      return done;
    } finally {
      if (done?.ok !== true) await once();
    }
  }

  /**
   * Brings the records in line with `each` and forgets it, unless `finishLast` has to follow, other people's servers are
   * still to be asked (./own-part.ts), or it was asked for again meanwhile, which is not finished then.
   */
  async function finish(each: Ended): Promise<Outcome<Finished>> {
    const { last, overtaken } = finishers[each.action];
    if (last !== undefined && each.attempt === RECORDS_DONE) return DONE;
    const done = await bringRecords(each);
    if (!done.ok || done.value === "conflict" || done.value === "untold" || isLeftForLater()) return done;
    if (last !== undefined)
      return (await ended.update(each, { state: "pending", attempt: RECORDS_DONE })) ? DONE : fail("failed");
    if (done.value === "stands" || (await ended.clear(each))) return done;
    if ((await standing(each)) !== undefined) return fail("failed");
    const over = overtaken === undefined ? OK : await overtaken(each);
    return over.ok ? DONE : over;
  }

  const lastOf = async (each: Ended): Promise<Outcome> => (await finishers[each.action].last?.(each)) ?? OK;
  /** The `last` of `each`, whether or not its records are done; both done, it is forgotten. `said`: what it came to. */
  async function finishLast(each: Ended, said?: Outcome): Promise<Outcome> {
    const done = said ?? (await lastOf(each));
    if (!done.ok) return done;
    const held = await standing(each);
    if (held?.version !== each.version || held.attempt !== RECORDS_DONE) return OK;
    return (await ended.clear(held)) ? OK : fail("failed");
  }

  /**
   * Everything `me` ended and is not finished; one that fails does not hold up the others. One in `conflict` is looked at
   * again as well: whoever lost their place on a list stays off it, and the record in the way may be gone.
   */
  async function finishAll(me: Did): Promise<Outcome> {
    let result: Outcome = OK;
    for (const each of (await ended.of(me)).filter(isEnded)) {
      if (each.actor !== me || each.state === "settling") continue;
      for (const step of [finish, finishLast]) {
        const done = await attempted<unknown>(step(each));
        if (!done.ok) result = done;
        else if (done.value === "untold" && result.ok) result = UNREACHED;
      }
    }
    return result;
  }

  /** Brings `me`'s own records in line with what others ended with them and have finished on their side. */
  async function settleAll(me: Did, away: Away): Promise<Outcome> {
    let result: Outcome = OK;
    for (const each of (await ended.of(me)).filter(isEnded)) {
      if (each.other !== me || each.state !== "settling") continue;
      const { settle } = finishers[each.action];
      const done = settle === undefined ? DONE : await attempted(settle(each, away));
      if (!done.ok) result = done;
      else if (done.value === "done") await ended.clear(each);
    }
    return result;
  }

  /**
   * Before `me` lets `other` in again: finishes what they ended before. Answers the one that only waits for that, which
   * stands until they are let in (`settled`): a decision that is refused, or fails, changes nothing about it. Nor does
   * it wait until they know of the end.
   */
  async function finishFirst(me: Did, other: Did, action: EndedAction): Promise<Outcome<Ended | undefined>> {
    const nothing = { ok: true as const, value: undefined };
    const held = await standing({ actor: me, other, action });
    if (held === undefined || held.state === "settling") return nothing;
    const done = held.state === "pending" ? await finish(held) : DONE;
    if (!done.ok) return done;
    const left = await standing(held);
    const waits = done.value === "untold" || left?.state === "conflict" || left?.attempt === RECORDS_DONE;
    return waits ? { ok: true, value: left } : nothing;
  }

  /** Forgets `each`, now that `other` is let in again. It fails when they ended the same once more meanwhile. */
  const settled = async (each: Ended): Promise<Outcome> =>
    (await ended.clear(each)) || (await standing(each)) === undefined ? OK : fail("failed");

  type Locked = (work: (me: Did) => Promise<Outcome>) => (me: Did) => Promise<Outcome>;
  /**
   * `own`: for what only the member's own server is asked, or everything unless `apart`: then what waits for the other
   * person's server as well comes in `elsewhere`.
   */
  type Turns = { readonly own: Locked; readonly elsewhere: Locked; readonly apart: () => Promise<boolean> };
  /** Whether the rest would meet the same, so it is left. */
  const stops = (failure: Failure): boolean => failure === "pds_unreachable" || grantGone(failure);

  /**
   * Records that `me` ends each of `actions` with `other`. Null when that failed, or either ended something after
   * `since`, when given: what was asked for later holds then.
   */
  async function begin(
    actions: readonly EndedAction[],
    me: Did,
    other: Did,
    since?: string,
    known: Readonly<Partial<Record<EndedAction, Seen>>> = {},
  ): Promise<Begun | null> {
    const askedAt = now();
    // Unread, only what is older than the ask counts as meant.
    const see = async (action: EndedAction) => {
      // ast-grep-ignore: no-silent-catch
      const looking = async () => finishers[action].see?.(me, other).catch(() => undefined);
      return [action, known[action] ?? (await within(looking(), MEANT_PATIENCE_MS, undefined))] as const;
    };
    const meant = await Promise.all(actions.map(see));
    const ask = { actor: me, other, actions, askedAt, records: Object.fromEntries(meant) };
    return ended.begin(since === undefined ? ask : { ...ask, since }).catch(() => null);
  }

  /**
   * Finishes what `begin` recorded; without `last` when the caller is about to undo that. Where the
   * other person's server is not ours, what the member's own keeps comes first, all of it, and then, in a turn of its
   * own, what that one has to do (./own-part.ts).
   */
  async function complete(begun: Begun, me: Did, turns: Turns, last = true): Promise<Outcome<Removed>> {
    const lasts = new Map<string, Outcome>();
    let left = false;
    let waits = false;
    const bring = async (each: Ended): Promise<Outcome> => {
      const done = await (begun.kept ? finish(each) : bringRecords(each));
      if (done.ok) waits ||= done.value === "conflict" || done.value === "untold";
      return done.ok ? OK : done;
    };
    const bringOwn = async (each: Ended): Promise<Outcome> => {
      const part = await ownPart(() => bring(each));
      left ||= part.left;
      // Whatever it came to without them, it is gone through again with them.
      return part.left && (part.value.ok || !grantGone(part.value.failure)) ? OK : part.value;
    };
    /** What is done of the others after a failure they would meet too: another server may keep the list. */
    const offOnly = async (each: Ended): Promise<unknown> => attempted(finishers[each.action].off(each));
    const offOwn = async (each: Ended): Promise<void> => {
      const part = await ownPart(() => offOnly(each));
      left ||= part.left;
    };
    const through =
      (step: (each: Ended) => Promise<Outcome>, others: (each: Ended) => Promise<unknown>) =>
      async (): Promise<Outcome> => {
        let result: Outcome = OK;
        let stopped = false;
        for (const each of begun.ended) {
          const held = begun.kept ? await standing(each) : each;
          if (held?.version !== each.version) continue;
          if (stopped) {
            await others(held);
            continue;
          }
          const done = await step(held);
          if (!done.ok) result = done;
          stopped = !done.ok && stops(done.failure);
        }
        for (const each of last ? begun.ended : []) {
          // Not once the member took it back, or asked anew, meanwhile.
          if (begun.kept && (await standing(each))?.version !== each.version) continue;
          const said = lasts.get(each.version) ?? (await lastOf(each));
          lasts.set(each.version, said);
          const done = await finishLast(each, said);
          if (!done.ok && result.ok) result = done;
        }
        return result;
      };
    const first = await turns.own((await turns.apart()) ? through(bringOwn, offOwn) : through(bring, offOnly))(me);
    // What chat did not take keeps nobody from being told.
    const goesOn = first.ok || !stops(first.failure);
    const offLists = async (each: Ended) => (await offOnly(each), OK);
    const rest = left ? await turns.elsewhere(through(goesOn ? bring : offLists, offOnly))(me) : OK;
    const done = first.ok ? rest : first;
    // With no row nothing finishes it later.
    if (!done.ok) return grantGone(done.failure) || !begun.kept ? done : { ok: true, value: { waiting: true } };
    // Not over until the member says which they want, or the other person knows; the visit looks at it again.
    if (waits) return { ok: true, value: { waiting: true } };
    // The port logs its own failure; the visit then finds nothing left to do.
    // ast-grep-ignore: no-silent-catch
    await begun.finished().catch(() => undefined);
    return { ok: true, value: { waiting: false } };
  }

  /**
   * Ends each of `actions` between `me` and `other`: recorded first, all at once, which waits for no lock and for the
   * member's data server only a moment, to name what they mean, then finished in `turns`. When only that fails the
   * member is told it is waiting, unless they have to sign in again for it. A server that is away is asked once: the
   * graph job goes on with the rest. `known`: what they mean, where that is known already.
   */
  const remove =
    (actions: readonly EndedAction[], turns: (other: Did) => Turns) =>
    async (me: Did, other: Did, known?: Readonly<Partial<Record<EndedAction, Seen>>>): Promise<Outcome<Removed>> => {
      if (me === other) return fail("self");
      const begun = await begin(actions, me, other, undefined, known);
      return begun === null ? fail("failed") : complete(begun, me, turns(other));
    };

  /**
   * A no to `other`'s request that cannot simply be written: a yes of the member's is still under way, or their server is
   * away. It is recorded and finished as the end of a friendship is, so it holds at once, also against the graph job. What
   * an earlier end waits for is kept with it. `request`: the one it is to, as the page showed it; `yes`: the friendship
   * that a yes under way would make. Null when it could not be recorded; `declined` finishes it.
   */
  const decline = async (me: Did, other: Did, request: string, yes: string | undefined): Promise<Begun | null> => {
    const action = "end_friendship";
    const before = await standing({ actor: me, other, action }).catch(() => null);
    if (before === null) return null;
    const meant =
      before === undefined
        ? { at: "", ...(yes === undefined ? {} : { id: yes }) }
        : (before.record ?? { at: before.askedAt });
    return begin([action], me, other, undefined, { [action]: { ...meant, declined: true, request } });
  };
  const declined =
    (turns: (other: Did) => Turns) =>
    async (me: Did, other: Did, begun: Begun): Promise<Outcome<Removed>> => {
      const done = await complete(begun, me, turns(other));
      // The no is through; what is left is what waited before it.
      const waits =
        done.ok &&
        done.value.waiting &&
        (await standing({ actor: me, other, action: "end_friendship" }))?.state !== "conflict";
      return done.ok ? { ok: true, value: { waiting: waits } } : done;
    };

  return { finishAll, settleAll, finishFirst, settled, begin, complete, remove, decline, declined };
}
