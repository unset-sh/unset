// The places runs take: MAX_RUNS in all and MAX_PER_PLUGIN of one plugin. A run that finds none free waits its turn, first
// come first served, for PLACE_WAIT_MS at most, so whoever keeps asking gets no more turns than the others.

/** Runs at once across every plugin, each a workerd process. */
export const MAX_RUNS = 4;
/** Runs at once of one plugin, so no plugin takes every place. More than one member may have (plugin-contract LIMITS). */
export const MAX_PER_PLUGIN = 2;
/**
 * How long a run waits for a place before it is answered `unavailable`. Less than the API waits for a silent runner past
 * the run's own time (RUN_GRACE_MS in its broker.ts, 5 s), so a run that waited still has all of its time.
 */
export const PLACE_WAIT_MS = 4_000;
/** Runs waiting at once, each with its module in memory, and of one plugin; one more is answered `unavailable` at once. */
export const MAX_WAITING = 16;
export const MAX_WAITING_PER_PLUGIN = 8;

/** Gives the place back. */
type Release = () => void;
type Waiting = { readonly plugin: string; readonly settle: (place: Release | null) => void };

export function createPlaces(waitMs = PLACE_WAIT_MS) {
  let running = 0;
  const perPlugin = new Map<string, number>();
  const waiting: Waiting[] = [];

  const hasPlace = (plugin: string) => running < MAX_RUNS && (perPlugin.get(plugin) ?? 0) < MAX_PER_PLUGIN;
  const hold = (plugin: string): Release => {
    running += 1;
    perPlugin.set(plugin, (perPlugin.get(plugin) ?? 0) + 1);
    return () => {
      running -= 1;
      const left = (perPlugin.get(plugin) ?? 1) - 1;
      if (left === 0) perPlugin.delete(plugin);
      else perPlugin.set(plugin, left);
      // The longest waiting run whose plugin has a place: one that waits for its own plugin holds up no other.
      const next = waiting.find((run) => hasPlace(run.plugin));
      next?.settle(hold(next.plugin));
    };
  };

  /** A place for a run of `plugin`, or null when none came free in time or `signal` aborted first. */
  return (plugin: string, signal: AbortSignal): Promise<Release | null> => {
    if (signal.aborted) return Promise.resolve(null);
    // A free place has nobody waiting for it: each one given back goes to the next in line.
    if (hasPlace(plugin)) return Promise.resolve(hold(plugin));
    const ofPlugin = waiting.filter((run) => run.plugin === plugin).length;
    if (waiting.length >= MAX_WAITING || ofPlugin >= MAX_WAITING_PER_PLUGIN) return Promise.resolve(null);
    return new Promise((resolve) => {
      const run: Waiting = {
        plugin,
        settle: (place) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", giveUp);
          waiting.splice(waiting.indexOf(run), 1);
          resolve(place);
        },
      };
      const giveUp = () => run.settle(null);
      const timer = setTimeout(giveUp, waitMs);
      signal.addEventListener("abort", giveUp);
      waiting.push(run);
    });
  };
}
