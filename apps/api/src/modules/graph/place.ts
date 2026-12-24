// What one visit of the graph job leaves for the next: where it stopped in the member's inbox, and which followers'
// servers did not answer. Text that the caller keeps with the member (libs/postgres/graph-due.ts), so another process
// goes on from it. A follower is in it as a digest of their DID and the member's, never by name.
import { createHash } from "node:crypto";
import type { Did } from "../../shared/identity/index.ts";
import { fail, field, type Outcome } from "./types.ts";

/** `cursor` asks for the writers that are left; `later` and `unread`: what the visits so far could not finish. */
export type Stopped = { readonly cursor: string; readonly later: boolean; readonly unread: boolean };

/** How long a server that did not answer is left alone: doubled from half a minute to an hour. */
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 60 * 60_000;
/** The most followers one member's place holds. */
const MOST = 100;
/** The clocks of two processes are not the same to the millisecond. */
const SOONEST_MS = 1_000;
/** What is left until `at`: nothing when that is further off than any wait, as after a visit whose clock was wrong. */
const until = (at: number) => (at - Date.now() > LONGEST_WAIT_MS ? 0 : at - Date.now());

/** How often in a row a server was asked in vain, and when it is asked again. */
type Wait = { readonly tries: number; readonly at: number };

function readWaits(kept: unknown): Map<string, Wait> {
  if (typeof kept !== "object" || kept === null) return new Map();
  return new Map(
    Object.entries(kept).flatMap(([name, wait]): [string, Wait][] => {
      const [tries, at] = Array.isArray(wait) ? (wait as unknown[]) : [];
      return typeof tries === "number" && typeof at === "number" ? [[name, { tries, at }]] : [];
    }),
  );
}

/**
 * The followers of `me` whose servers did not answer. Each is asked again on its own time, however often the member is
 * visited before, so they hold up nothing that others left, and being asked for more often does not ask them more often.
 */
export function awayFrom(me: Did, kept?: unknown, since = Date.now()) {
  const before = readWaits(kept);
  const waits = new Map(before);
  const answered = new Set<string>();
  const nameOf = (who: Did) => createHash("sha256").update(`${me} ${who}`).digest("base64url").slice(0, 12);
  return {
    /** What `who`'s server says to `ask`; unasked, `pds_unreachable` until its time has come. */
    async ask<T>(who: Did, ask: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
      const name = nameOf(who);
      if (until(waits.get(name)?.at ?? 0) > 0) return fail("pds_unreachable");
      const answer = await ask();
      if (answer.ok || answer.failure !== "pds_unreachable") {
        answered.add(name);
        return answer;
      }
      answered.delete(name);
      const tries = (before.get(name)?.tries ?? 0) + 1;
      if (waits.has(name) || waits.size < MOST)
        waits.set(name, { tries, at: Date.now() + Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (tries - 1)) });
      return answer;
    },
    /** Whether the time to ask `who` again has not come. */
    waits: (who: Did): boolean => until(waits.get(nameOf(who))?.at ?? 0) > 0,
    /** Whether `who` is asked again without anyone having to see to it. */
    has: (who: Did): boolean => waits.has(nameOf(who)) && !answered.has(nameOf(who)),
    /** The whole inbox was gone through, and every list and ending after it: whoever was to be asked all that time and was not has nothing left there. */
    finished() {
      for (const [name, { at }] of waits) if (at <= since) waits.delete(name);
    },
    /** In how many ms the next of them is asked; null when there is none. */
    nextMs(): number | null {
      const times = [...waits].filter(([name]) => !answered.has(name)).map(([, { at }]) => until(at));
      return times.length === 0 ? null : Math.max(SOONEST_MS, Math.min(...times));
    },
    /** For the next visit, with where this one stopped, if it did. */
    place(stopped?: Stopped): string | undefined {
      const left = [...waits]
        .filter(([name]) => !answered.has(name))
        .map(([name, { tries, at }]) => [name, [tries, at]]);
      if (left.length === 0) return stopped === undefined ? undefined : JSON.stringify(stopped);
      const away = { away: Object.fromEntries(left) as unknown };
      return JSON.stringify(stopped === undefined ? away : { ...stopped, ...away, since });
    },
  };
}
export type Away = ReturnType<typeof awayFrom>;

/** What `place` says; text of another kind is none, and the visit begins anew. */
export function readPlace(me: Did, text: string | undefined): { readonly stopped?: Stopped; readonly away: Away } {
  let place: unknown;
  try {
    place = text === undefined ? undefined : JSON.parse(text);
  } catch {
    return { away: awayFrom(me) };
  }
  const [cursor, since] = [field(place, "cursor"), field(place, "since")];
  if (typeof cursor !== "string") return { away: awayFrom(me, field(place, "away")) };
  return {
    stopped: { cursor, later: field(place, "later") === true, unread: field(place, "unread") === true },
    away: awayFrom(me, field(place, "away"), typeof since === "number" ? since : undefined),
  };
}
