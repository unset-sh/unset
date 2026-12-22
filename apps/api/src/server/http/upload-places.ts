// How many picture uploads one API process takes at once. A picture is up to 30 MB and held whole while it is checked
// and converted, so a place is taken before any of its body is read, and given back once the request has its answer.

export const UPLOADS_AT_ONCE = 2;

/** How long an upload waits for a place: short of the 10 s web leaves over the image worker's own timeout. */
export const UPLOAD_WAIT_MS = 5_000;

export function createUploadPlaces(waitMs = UPLOAD_WAIT_MS) {
  const held = new WeakSet<Request>();
  const waiting = new Set<() => void>();
  let free = UPLOADS_AT_ONCE;
  return {
    /** Whether `request` got a place, the longest waiting first; false once it has waited `waitMs`. */
    async take(request: Request): Promise<boolean> {
      if (free > 0) free -= 1;
      else {
        const given = await new Promise<boolean>((answer) => {
          const next = () => {
            clearTimeout(late);
            answer(true);
          };
          const late = setTimeout(() => {
            waiting.delete(next);
            answer(false);
          }, waitMs);
          waiting.add(next);
        });
        if (!given) return false;
      }
      held.add(request);
      return true;
    },
    /** Gives back the place `request` holds, if any, to the next one waiting. */
    giveBack(request: Request): void {
      if (!held.delete(request)) return;
      const [next] = waiting;
      if (next === undefined) free += 1;
      else {
        waiting.delete(next);
        next();
      }
    },
  };
}
