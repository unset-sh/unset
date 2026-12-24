// The few pictures this process takes at once, each of which may be 30 MB in memory. A member has one place. When all are
// taken, whoever comes next waits in line without a byte of theirs being read, and the one that arrives slowest, below a
// modest pace, has to go for them. With nobody waiting a slow sender keeps the place for as long as a body may take.
import { GRACE_MS, MAX_IN_FLIGHT, MAX_WAITING, MODEST_PACE, PLACE_WAIT_MS } from "./limits.ts";

export type Place = {
  /** Settles when the place is needed for someone else. */
  readonly tooSlow: Promise<"too_slow">;
  arrived(bytes: number): void;
  /** The body is in memory: how fast it came no longer matters. */
  whole(): void;
  /** Its answer is out, and the rest of the body is about to be cut off. */
  leaving(): void;
  release(): void;
};

type Held = {
  state: "arriving" | "whole" | "leaving";
  readonly since: number;
  /** When the last part came. */
  last: number;
  total: number;
  /** What had arrived when, at most a few a second; the first is at or before the span that counts. */
  marks: { at: number; total: number }[];
  readonly give: () => void;
};
type Waiting = (place: Place | "crowded") => void;

const TICK_MS = 250;

export type UploadPlaces = ReturnType<typeof createUploadPlaces>;

export function createUploadPlaces({
  graceMs = GRACE_MS,
  waitMs = PLACE_WAIT_MS,
  now = () => performance.now(),
}: { readonly graceMs?: number; readonly waitMs?: number; readonly now?: () => number } = {}) {
  /** Those with a place, and those in line for one. */
  const members = new Set<string>();
  const held = new Set<Held>();
  const line = new Set<Waiting>();
  let ticking: ReturnType<typeof setInterval> | undefined;

  function place(): Place {
    const { promise: tooSlow, resolve } = Promise.withResolvers<"too_slow">();
    const since = now();
    const mine: Held = {
      state: "arriving",
      since,
      last: since,
      total: 0,
      marks: [{ at: since, total: 0 }],
      give: () => resolve("too_slow"),
    };
    held.add(mine);
    return {
      tooSlow,
      arrived(bytes) {
        const at = now();
        if (at - (mine.marks.at(-1)?.at ?? 0) >= TICK_MS) mine.marks.push({ at, total: mine.total });
        while ((mine.marks[1]?.at ?? Infinity) <= at - graceMs) mine.marks.shift();
        mine.last = at;
        mine.total += bytes;
      },
      whole: () => {
        if (mine.state === "arriving") mine.state = "whole";
      },
      leaving: () => {
        mine.state = "leaving";
      },
      release: () => {
        if (held.delete(mine)) serve();
      },
    };
  }

  /** Bytes a second over the last `graceMs`. */
  function paceOf({ marks, total, last }: Held): number {
    const from = now() - graceMs;
    if (last <= from) return 0;
    const before = marks.findLast(({ at }) => at <= from) ?? { total: 0 };
    return ((total - before.total) * 1_000) / graceMs;
  }

  /** Gives free places to those first in line, and asks for as many more as are waited for. */
  function serve() {
    for (const next of line) {
      if (held.size >= MAX_IN_FLIGHT) break;
      next(place());
    }
    const leaving = [...held].filter(({ state }) => state === "leaving").length;
    const slow = [...held]
      .filter(({ state, since }) => state === "arriving" && now() - since >= graceMs)
      .map((each) => ({ each, pace: paceOf(each) }))
      .filter(({ pace }) => pace < MODEST_PACE)
      .toSorted((a, b) => a.pace - b.pace);
    for (const { each } of slow.slice(0, Math.max(0, line.size - leaving))) {
      each.state = "leaving";
      each.give();
    }
    if (line.size > 0) ticking ??= setInterval(serve, TICK_MS);
    else {
      clearInterval(ticking);
      ticking = undefined;
    }
  }

  /** The next free place, for as long as `waitMs`; `crowded` when none came or `signal`, the caller leaving, fired. */
  function next(signal: AbortSignal): Promise<Place | "crowded"> {
    if (line.size === 0 && held.size < MAX_IN_FLIGHT) return Promise.resolve(place());
    if (line.size >= MAX_WAITING || signal.aborted) return Promise.resolve("crowded");
    return new Promise((done) => {
      const answer: Waiting = (given) => {
        line.delete(answer);
        clearTimeout(late);
        signal.removeEventListener("abort", stop);
        done(given);
      };
      const stop = () => answer("crowded");
      const late = setTimeout(stop, waitMs);
      signal.addEventListener("abort", stop, { once: true });
      line.add(answer);
      serve();
    });
  }

  return {
    /** A place for `member`; `busy` when they have one, or are in line for one, already. */
    async take(member: string, signal: AbortSignal): Promise<Place | "busy" | "crowded"> {
      if (members.has(member)) return "busy";
      members.add(member);
      const given = await next(signal);
      if (given === "crowded") {
        members.delete(member);
        return given;
      }
      let released = false;
      return {
        ...given,
        release() {
          if (released) return;
          released = true;
          members.delete(member);
          given.release();
        },
      };
    },
    /** How many places are taken, and how many wait for one. */
    count: () => ({ held: held.size, waiting: line.size }),
  };
}
