// How many picture uploads one API process takes at once. A picture is up to 30 MB and held whole while it is checked
// and converted, so a place is taken before any of its body is read, and given back once the request has its answer. The
// body has a time to arrive in, so a caller who sends slowly cannot keep the place.

export const UPLOADS_AT_ONCE = 2;

/** How long an upload waits for a place: short of the 10 s web leaves over the image worker's own timeout. */
export const UPLOAD_WAIT_MS = 5_000;

/** How long the body may take from the moment its place is given: as long as web waits for the whole answer. */
export const UPLOAD_BODY_MS = 40_000;

/** `request` with a body that fails, and stops being read, once `late` aborts. */
const readUntil = (request: Request, late: AbortSignal): Request =>
  request.body === null
    ? request
    : new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), { signal: late }),
      });

export function createUploadPlaces(waitMs = UPLOAD_WAIT_MS, bodyMs = UPLOAD_BODY_MS) {
  /** The timer that ends each held request's body. */
  const held = new Map<Request, ReturnType<typeof setTimeout>>();
  const waiting = new Set<() => void>();
  let free = UPLOADS_AT_ONCE;
  return {
    /**
     * A place for `request`, the longest waiting first: the request to read in its stead, or null once it has waited
     * `waitMs`.
     */
    async take(request: Request): Promise<Request | null> {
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
        if (!given) return null;
      }
      const late = new AbortController();
      const timer = setTimeout(() => late.abort(new Error("The body took too long to arrive")), bodyMs);
      held.set(request, timer);
      return readUntil(request, late.signal);
    },
    /** Gives back the place `request` holds, if any, to the next one waiting. */
    giveBack(request: Request): void {
      const timer = held.get(request);
      if (timer === undefined) return;
      clearTimeout(timer);
      held.delete(request);
      const [next] = waiting;
      if (next === undefined) free += 1;
      else {
        waiting.delete(next);
        next();
      }
    },
  };
}
