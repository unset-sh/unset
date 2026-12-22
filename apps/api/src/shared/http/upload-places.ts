// How many picture uploads one API process takes at once, and how a slow sender is kept from holding up the others. A
// picture is up to 30 MB and stays in memory until it is converted. So the pictures held, still arriving or whole, are
// limited, and the ones being checked and converted are limited apart: a picture still arriving takes no place there. A
// member has one upload at a time, and each body has a time to arrive in.
import { BodyTooLargeError, readCapped } from "@unset-sh/server-kit";

/** Pictures in memory at once, 30 MB each at most. */
export const PICTURES_HELD = 6;
/** Pictures checked and converted at once, each of which needs several copies of its file. */
export const UPLOADS_AT_ONCE = 2;
/** How long an upload waits for each place: both together stay short of the 10 s web leaves over the worker's timeout. */
export const UPLOAD_WAIT_MS = 4_000;
/** How long the body may take once it may arrive. */
export const UPLOAD_BODY_MS = 20_000;

/** `busy`: this member is already uploading, or no place came free. `incomplete`: the body stopped, or took too long. */
export type UploadRefusal = "busy" | "incomplete" | "too_large";

/** `count` places, given in the order they were asked for: how to give one back, or null after `waitMs` without one. */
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
  return async (): Promise<(() => void) | null> => {
    if (free > 0) {
      free -= 1;
      return giveBack;
    }
    const { promise, resolve } = Promise.withResolvers<(() => void) | null>();
    const next = () => {
      clearTimeout(late);
      resolve(giveBack);
    };
    const late = setTimeout(() => {
      waiting.delete(next);
      resolve(null);
    }, waitMs);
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

  async function received(
    request: Request,
    maxBytes: number,
  ): Promise<Uint8Array<ArrayBuffer> | Exclude<UploadRefusal, "busy">> {
    try {
      return await readCapped(request, maxBytes, AbortSignal.timeout(bodyMs));
    } catch (error) {
      // Anything else is the sender's: too slow, or gone.
      return error instanceof BodyTooLargeError ? "too_large" : "incomplete";
    }
  }

  return {
    /** Runs `work` on the picture `request` carries once it is whole and has a place, or says why it did not. */
    async take<T>(
      member: string,
      request: Request,
      maxBytes: number,
      work: (picture: Uint8Array<ArrayBuffer>) => Promise<T>,
    ): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: UploadRefusal }> {
      if (members.has(member)) return { ok: false, reason: "busy" };
      members.add(member);
      let letGo: (() => void) | null = null;
      let done: (() => void) | null = null;
      try {
        letGo = await hold();
        if (letGo === null) return { ok: false, reason: "busy" };
        const picture = await received(request, maxBytes);
        if (typeof picture === "string") return { ok: false, reason: picture };
        done = await convert();
        if (done === null) return { ok: false, reason: "busy" };
        // The sender left while it waited: nobody would get the draft.
        if (request.signal.aborted) return { ok: false, reason: "incomplete" };
        return { ok: true, value: await work(picture) };
      } finally {
        done?.();
        letGo?.();
        members.delete(member);
      }
    },
  };
}
