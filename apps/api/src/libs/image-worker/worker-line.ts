// The line in front of the image worker's one turn for reading. Anyone may write a file that takes the worker seconds,
// so the turn goes to the account that used the least of its time lately, not to who came first: one that keeps it busy
// waits behind everyone else. A share for each account's server would not do, as anyone may run many servers.
import type { Taken } from "../../shared/http/places.ts";

/** After this long, half of what an account used is forgotten. */
const HALF_MS = 10 * 60_000;
/** Less than this is as good as nothing, and needs no entry. */
const NOTHING_MS = 1;
const SWEEP_EVERY_MS = 60_000;

type Waiting = { readonly source: string; readonly settle: (turn: boolean) => void };

/** The worker's time each account used lately. */
function createUsage(now: () => number) {
  const used = new Map<string, { readonly ms: number; readonly at: number }>();
  let sweptAt = now();
  const of = (source: string) => {
    const entry = used.get(source);
    return entry === undefined ? 0 : entry.ms * 2 ** ((entry.at - now()) / HALF_MS);
  };
  const add = (source: string, ms: number) => {
    used.set(source, { ms: of(source) + ms, at: now() });
    if (now() - sweptAt < SWEEP_EVERY_MS) return;
    sweptAt = now();
    for (const each of used.keys()) if (of(each) < NOTHING_MS) used.delete(each);
  };
  return { of, add };
}

/**
 * Runs `work` for `source` when its turn comes. `busy` after `waitMs` without one, or while `most` are under way, the one
 * that runs included, unless one that waits used more than `source`: the heaviest of them is sent away instead.
 */
export function createWorkerLine(most: number, waitMs: number, now: () => number) {
  const usage = createUsage(now);
  const line: Waiting[] = [];
  let taken = false;

  /** The one that waits and used the least, or the most; of equals, whoever came first. */
  const pick = (heaviest: boolean) => {
    const sign = heaviest ? -1 : 1;
    return line.reduce<Waiting | undefined>(
      (best, each) => (best === undefined || sign * (usage.of(each.source) - usage.of(best.source)) < 0 ? each : best),
      undefined,
    );
  };
  const settle = (one: Waiting, turn: boolean) => {
    line.splice(line.indexOf(one), 1);
    one.settle(turn);
  };
  const next = () => {
    const one = pick(false);
    if (one === undefined) taken = false;
    else settle(one, true);
  };
  const makeRoom = (source: string) => {
    if (line.length + 1 < most) return true;
    const heaviest = pick(true);
    if (heaviest === undefined || usage.of(heaviest.source) <= usage.of(source)) return false;
    settle(heaviest, false);
    return true;
  };
  const turnFor = async (source: string) => {
    if (!taken) return (taken = true);
    if (!makeRoom(source)) return false;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const late = setTimeout(() => settle(one, false), waitMs);
    const one: Waiting = {
      source,
      settle: (turn) => {
        clearTimeout(late);
        resolve(turn);
      },
    };
    line.push(one);
    return promise;
  };

  return async <T>(source: string, work: () => Promise<T>): Promise<Taken<T>> => {
    if (!(await turnFor(source))) return { ok: false, reason: "busy" };
    const begun = now();
    try {
      return { ok: true, value: await work() };
    } finally {
      usage.add(source, now() - begun);
      next();
    }
  };
}
