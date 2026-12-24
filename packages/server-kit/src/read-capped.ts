// Reading a request or response body from an untrusted source, up to a byte cap, so oversized input stops at the edge.

/**
 * The cap on a request body that no route raised: every ordinary call to the API, and an agent's call where web takes it
 * in. Both processes hold it for themselves, so web passes on nothing the API would refuse for its size.
 */
export const MAX_REQUEST_BODY_BYTES = 32 * 1024;

/** The body was larger than its cap. The message names the cap and carries none of the body's bytes. */
export class BodyTooLargeError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`body exceeds ${maxBytes} bytes`);
    this.maxBytes = maxBytes;
    this.name = "BodyTooLargeError";
  }
}

/** A `Request` or `Response`: a body and the headers that may declare its length. */
export type Message = { readonly body: ReadableStream<Uint8Array> | null; readonly headers: Headers };

/** The length a message declares, or 0 when it declares none. Any number of digits: one too large to be exact is over every cap. */
function declaredLength(headers: Headers): number {
  const raw = headers.get("content-length");
  return raw !== null && /^\d+$/.test(raw) ? Number(raw) : 0;
}

/** Rejects with the signal's own reason when it aborts. `work` stays observed, so a late rejection is not an unhandled one. */
export function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the reason is the caller's, passed on as it is
    const fail = () => reject(signal.reason);
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", fail));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
}

/** The room a body gets before any of it arrived, at most: a length is only a claim until the bytes are here. */
const FIRST_ROOM = 64 * 1024;

/** `bytes` with room for `needed`, and for `times` as much up to `most`, so a body in small parts is not copied for each. */
function withRoom(
  bytes: Uint8Array<ArrayBuffer>,
  needed: number,
  times: number,
  most: number,
): Uint8Array<ArrayBuffer> {
  if (needed <= bytes.byteLength) return bytes;
  const larger = new Uint8Array(Math.max(needed, Math.min(most, needed * times)));
  larger.set(bytes);
  return larger;
}

/**
 * The whole body, at most `maxBytes` long. A declared length over the cap is refused before any byte is read;
 * otherwise bytes are counted as they stream and the read ends at the first byte past the cap. Room is made as they
 * arrive: a declared length sets where it ends and lets it grow in few steps, so such a body is held about once. Throws
 * `BodyTooLargeError` over the cap and the signal's reason when it aborts, and cancels the body either way. A missing
 * body reads as empty.
 */
export async function readCapped(
  message: Message,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("maxBytes must be a whole number of bytes");
  const reader = message.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  let total = 0;
  try {
    signal?.throwIfAborted();
    const declared = declaredLength(message.headers);
    if (declared > maxBytes) throw new BodyTooLargeError(maxBytes);
    let bytes = new Uint8Array(Math.min(declared, FIRST_ROOM));
    while (true) {
      const { done, value } = await (signal === undefined ? reader.read() : untilAbort(reader.read(), signal));
      signal?.throwIfAborted();
      if (done) return total === bytes.byteLength ? bytes : bytes.slice(0, total);
      const start = total;
      total += value.byteLength;
      if (total > maxBytes) throw new BodyTooLargeError(maxBytes);
      // Past what was declared, or with nothing declared, only the cap says where it ends.
      bytes = total > declared ? withRoom(bytes, total, 2, maxBytes) : withRoom(bytes, total, 8, declared);
      bytes.set(value, start);
    }
  } catch (error) {
    // Not awaited: a source that never answers holds up no caller.
    // ast-grep-ignore: no-silent-catch
    reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}
