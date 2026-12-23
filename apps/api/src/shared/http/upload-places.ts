// How many picture uploads one API process takes at once, and how a slow sender is kept from holding up the others. A
// picture is up to 30 MB and stays in memory until it is converted. So the pictures held, still arriving or whole, are
// limited, and the ones being checked and converted are limited apart: a picture still arriving takes no place there. A
// member has one picture at a time, sent or taken from their library, and each body has a time to arrive in. A caller who
// leaves is out of every line at once.
import { BodyTooLargeError, readCapped } from "@unset-sh/server-kit";

/** Pictures in memory at once, 30 MB each at most. */
export const PICTURES_HELD = 6;
/** Pictures checked and converted at once, each of which needs several copies of its file. */
export const UPLOADS_AT_ONCE = 2;
/** How long an upload waits for each place: both together stay short of the 10 s web leaves over the worker's timeout. */
export const UPLOAD_WAIT_MS = 4_000;
/** How long the body may take once it may arrive. */
export const UPLOAD_BODY_MS = 20_000;

/**
 * `busy`: this member already has a picture under way, or no place came free. `incomplete`: the body stopped or took too
 * long, or the caller left.
 */
export type UploadRefusal = "busy" | "incomplete" | "too_large";
type Taken<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: UploadRefusal };

/**
 * `count` places, given in the order they were asked for: how to give one back, or null after `waitMs` without one or
 * once `signal` aborts, which takes the caller out of the line.
 */
function createPlaces(count: number, waitMs: number) {
  const waiting = new Set<() => void>();
  let free = count;
  const giveBack = () => {
    const [next] = waiting;
    if (next === undefined) free += 1;
    else {
      waiting.delete(next);
      next();
    }
  };
  return async (signal: AbortSignal): Promise<(() => void) | null> => {
    if (signal.aborted) return null;
    if (free > 0) {
      free -= 1;
      return giveBack;
    }
    const { promise, resolve } = Promise.withResolvers<(() => void) | null>();
    const leave = () => {
      waiting.delete(next);
      settle(null);
    };
    const late = setTimeout(leave, waitMs);
    const settle = (place: (() => void) | null) => {
      clearTimeout(late);
      signal.removeEventListener("abort", leave);
      resolve(place);
    };
    const next = () => settle(giveBack);
    signal.addEventListener("abort", leave, { once: true });
    waiting.add(next);
    return promise;
  };
}

export type UploadPlaces = ReturnType<typeof createUploadPlaces>;

export function createUploadPlaces({
  waitMs = UPLOAD_WAIT_MS,
  bodyMs = UPLOAD_BODY_MS,
}: { readonly waitMs?: number; readonly bodyMs?: number } = {}) {
  const hold = createPlaces(PICTURES_HELD, waitMs);
  const convert = createPlaces(UPLOADS_AT_ONCE, waitMs);
  const members = new Set<string>();

  /** Runs `work` in one of `places`, given back however it ends. */
  async function within<T>(
    places: ReturnType<typeof createPlaces>,
    signal: AbortSignal,
    work: () => Promise<Taken<T>>,
  ): Promise<Taken<T>> {
    const giveBack = await places(signal);
    if (giveBack === null) return { ok: false, reason: signal.aborted ? "incomplete" : "busy" };
    try {
      // The caller left as the place came: nobody would get the draft.
      return signal.aborted ? { ok: false, reason: "incomplete" } : await work();
    } finally {
      giveBack();
    }
  }

  /** Runs `work` as the one picture `member` has under way. */
  async function alone<T>(member: string, work: () => Promise<Taken<T>>): Promise<Taken<T>> {
    if (members.has(member)) return { ok: false, reason: "busy" };
    members.add(member);
    try {
      return await work();
    } finally {
      members.delete(member);
    }
  }

  const converting = <T>(signal: AbortSignal, work: () => Promise<T>) =>
    within<T>(convert, signal, async () => ({ ok: true, value: await work() }));

  async function received(
    request: Request,
    maxBytes: number,
  ): Promise<Uint8Array<ArrayBuffer> | Exclude<UploadRefusal, "busy">> {
    try {
      return await readCapped(request, maxBytes, AbortSignal.any([request.signal, AbortSignal.timeout(bodyMs)]));
    } catch (error) {
      // Anything else is the sender's: too slow, or gone.
      return error instanceof BodyTooLargeError ? "too_large" : "incomplete";
    }
  }

  return {
    /**
     * Runs `work` on the picture `request` carries once it is whole and has a place, or says why it did not.
     * `refusal` is asked before any of it is read; what it answers is the answer. The picture is empty once `work` is
     * done, so `work` keeps a copy of what it still needs.
     */
    take: <R extends string, T>(
      member: string,
      request: Request,
      maxBytes: number,
      refusal: () => Promise<R | undefined>,
      work: (picture: Uint8Array<ArrayBuffer>) => Promise<T>,
    ): Promise<Taken<R | T>> =>
      alone(member, () =>
        within<R | T>(hold, request.signal, async () => {
          const refused = await refusal();
          if (refused !== undefined) return { ok: true, value: refused };
          const picture = await received(request, maxBytes);
          if (typeof picture === "string") return { ok: false, reason: picture };
          try {
            return await converting(request.signal, () => work(picture));
          } finally {
            // Detached, which frees it now: collected later, the pictures already answered would outweigh those held.
            picture.buffer.transfer(0);
          }
        }),
      ),

    /**
     * Runs `work` on a picture unset reads itself, small enough to need no place in memory: `read` gives it, or the
     * answer when there is none.
     */
    reuse: <P, A extends string, T>(
      member: string,
      signal: AbortSignal,
      read: () => Promise<{ readonly ok: true; readonly picture: P } | { readonly ok: false; readonly answer: A }>,
      work: (picture: P) => Promise<T>,
    ): Promise<Taken<A | T>> =>
      alone<A | T>(member, async () => {
        const got = await read();
        return got.ok ? converting(signal, () => work(got.picture)) : { ok: true, value: got.answer };
      }),
  };
}
