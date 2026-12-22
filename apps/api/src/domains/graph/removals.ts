// Finishing what a member ended (./ended.ts): the records are brought to say it too, and only then is it forgotten. The
// request that asked tries at once, and the graph job goes on after a failure. Both hold the member's lock.
import type { Did } from "../identity/index.ts";
import type { Context } from "./context.ts";
import { type Ended, type EndedAction, type Finished, pagesClosed } from "./ended.ts";
import { fail, grantGone, OK, type Outcome } from "./types.ts";

/** `waiting`: nobody gets in any more, and a data server is still to be told. */
export type Removed = { readonly waiting: boolean };

type Finisher = {
  /** Brings the records in line with `ended`. Safe to repeat; `first` is the request's own try, right after the ask. */
  readonly finish: (ended: Ended, first: boolean) => Promise<Outcome<Finished>>;
  /** The other person did what they may do again while it was being finished, so what that gave them is put back. */
  readonly overtaken?: (ended: Ended) => Promise<Outcome>;
};

export function createRemovals({ ended, now }: Context, finishers: Readonly<Record<EndedAction, Finisher>>) {
  const standing = async ({ actor, other, action }: Pick<Ended, "actor" | "other" | "action">) =>
    (await ended.between(actor, other)).find((each) => each.actor === actor && each.action === action);

  /** Finishes `each` and forgets it, unless it was asked for again meanwhile, which is not finished then. */
  async function finish(each: Ended, first = false): Promise<Outcome> {
    const { finish: bring, overtaken } = finishers[each.action];
    const done = await bring(each, first);
    if (!done.ok) return done;
    if (done.value === "stands" || (await ended.clear(each))) return OK;
    if ((await standing(each)) !== undefined) return fail("failed");
    return overtaken === undefined ? OK : overtaken(each);
  }

  /** Everything `me` ended and is not finished; one that fails does not hold up the others. */
  async function finishAll(me: Did): Promise<Outcome> {
    let result: Outcome = OK;
    for (const each of await ended.of(me)) {
      if (each.actor !== me || each.state !== "pending") continue;
      const done = await finish(each);
      if (!done.ok) result = done;
    }
    return result;
  }

  /**
   * Before `me` lets `other` in again: finishes what `known`, read when they asked for that, says was ended. Someone
   * who asked to end it since wins, so nothing is given then. One that only waits for the member to say what they want
   * is answered by this.
   */
  async function finishFirst(me: Did, other: Did, action: EndedAction, known: readonly Ended[]): Promise<Outcome> {
    const held = await standing({ actor: me, other, action });
    if (held === undefined) return OK;
    if (!known.some(({ version }) => version === held.version)) return fail("failed");
    if (held.state === "settling") return OK;
    if (held.state === "conflict") return (await ended.clear(held)) ? OK : fail("failed");
    return finish(held);
  }

  /**
   * Ends each of `actions` between `me` and `other`: recorded first, all at once, which waits for no lock and no data
   * server, then finished within `locked`. When only that fails the member is told it is waiting, unless they have to
   * sign in again for it. A server that is away is asked once: the graph job goes on with the rest.
   */
  const remove =
    (actions: readonly EndedAction[], locked: (work: (me: Did) => Promise<Outcome>) => (me: Did) => Promise<Outcome>) =>
    async (me: Did, other: Did): Promise<Outcome<Removed>> => {
      if (me === other) return fail("self");
      const ask = { actor: me, other, actions, askedAt: now() };
      const pages = actions.flatMap((action) => pagesClosed({ actor: me, other, action }));
      const begun = await ended.begin(ask, pages).catch(() => null);
      if (begun === null) return fail("failed");
      const done = await locked(async () => {
        let result: Outcome = OK;
        for (const each of begun.ended) {
          const held = await standing(each);
          if (held?.version !== each.version) continue;
          const done = await finish(held, true);
          if (!done.ok) result = done;
          if (!done.ok && (done.failure === "pds_unreachable" || grantGone(done.failure))) break;
        }
        return result;
      })(me);
      if (!done.ok) return grantGone(done.failure) ? done : { ok: true, value: { waiting: true } };
      // The port logs its own failure; the visit then finds nothing left to do.
      // ast-grep-ignore: no-silent-catch
      await begun.finished().catch(() => undefined);
      return { ok: true, value: { waiting: false } };
    };

  return { finishAll, finishFirst, remove };
}
