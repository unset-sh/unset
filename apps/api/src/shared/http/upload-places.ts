// How many picture uploads one API process takes at once, and how a slow sender is kept from holding up the others. A
// picture is up to 30 MB and stays in memory until it is converted. So the pictures held, still arriving or whole, are
// limited, and the ones being checked and converted are limited apart: a picture still arriving takes no place there. A
// member has one picture at a time, sent or taken from their library, and each body has a time to arrive in. A caller who
// leaves is out of every line at once.
import { BodyTooLargeError, readCapped } from "@unset-sh/server-kit";
import { createOneEach, createPlaces, type NoPlace, type Taken, within } from "./places.ts";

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
export type UploadRefusal = NoPlace | "too_large";

export type UploadPlaces = ReturnType<typeof createUploadPlaces>;

export function createUploadPlaces({
  waitMs = UPLOAD_WAIT_MS,
  bodyMs = UPLOAD_BODY_MS,
}: { readonly waitMs?: number; readonly bodyMs?: number } = {}) {
  const hold = createPlaces(PICTURES_HELD, waitMs);
  const convert = createPlaces(UPLOADS_AT_ONCE, waitMs);
  const alone = createOneEach();

  const converting = <T>(signal: AbortSignal, work: () => Promise<T>) =>
    within<T, NoPlace>(convert, signal, async () => ({ ok: true, value: await work() }));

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
    ): Promise<Taken<R | T, UploadRefusal>> =>
      alone(member, () =>
        within<R | T, UploadRefusal>(hold, request.signal, async () => {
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
      alone<A | T, NoPlace>(member, async () => {
        const got = await read();
        return got.ok ? converting(signal, () => work(got.picture)) : { ok: true, value: got.answer };
      }),
  };
}
