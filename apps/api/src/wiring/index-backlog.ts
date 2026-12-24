// For how long the public records that wait to be read have not become fewer. The number alone says little: thousands
// wait while a large repo is read, and are gone minutes later.

/** So many wait now and then on any day. */
const FEW = 100;
/** Fewer by a tenth than at their most is progress; less than that also comes and goes while they grow. */
const PROGRESS = 0.9;

export function createBacklog(now: () => number = () => performance.now()) {
  /** When there last was progress, or the counting began, and the most that waited since. */
  let since = now();
  let most = 0;
  return {
    /** What waits now. `undefined`, when Tap does not say, is no progress: nobody would see it grow. */
    counted(waiting: number | undefined): void {
      if (waiting === undefined) return;
      if (waiting <= FEW || waiting <= most * PROGRESS) {
        since = now();
        most = waiting;
      } else most = Math.max(most, waiting);
    },
    behindS: () => Math.floor((now() - since) / 1000),
  };
}
