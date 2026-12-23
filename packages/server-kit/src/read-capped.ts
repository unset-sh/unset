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

function concat(chunks: readonly Uint8Array[], total: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * The whole body, at most `maxBytes` long. A declared length over the cap is refused before any byte is read;
 * otherwise bytes are counted as they stream and the read ends at the first byte past the cap. Throws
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
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    signal?.throwIfAborted();
    if (declaredLength(message.headers) > maxBytes) throw new BodyTooLargeError(maxBytes);
    while (true) {
      const { done, value } = await (signal === undefined ? reader.read() : untilAbort(reader.read(), signal));
      signal?.throwIfAborted();
      if (done) return concat(chunks, total);
      total += value.byteLength;
      if (total > maxBytes) throw new BodyTooLargeError(maxBytes);
      chunks.push(value);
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
