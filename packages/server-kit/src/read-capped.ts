// Reading a request or response body from an untrusted source, up to a byte cap, so oversized input stops at the edge.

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

const abortReason = (signal: AbortSignal) => (signal.reason instanceof Error ? signal.reason : new Error("AbortError"));

function declaredLength(headers: Headers): number | undefined {
  const raw = headers.get("content-length");
  if (raw === null || !/^\d+$/.test(raw)) return undefined;
  const length = Number(raw);
  return Number.isSafeInteger(length) ? length : undefined;
}

/** Rejects when `signal` aborts. `work` stays observed, so a late rejection is not an unhandled one. */
export function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(abortReason(signal));
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", fail));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
}

function concat(chunks: readonly Uint8Array[], total: number): Uint8Array {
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
 * otherwise bytes are counted as they stream and the read is cancelled at the first byte past the cap. Throws
 * `BodyTooLargeError` over the cap and the signal's reason when it aborts. A missing body reads as empty.
 */
export async function readCapped(message: Message, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  if (signal?.aborted) throw abortReason(signal);
  const body = message.body;
  if (body === null) return new Uint8Array(0);
  const declared = declaredLength(message.headers);
  if (declared !== undefined && declared > maxBytes) {
    // A body being refused is cancelled; a cancel that fails changes nothing.
    // ast-grep-ignore: no-silent-catch
    await body.cancel().catch(() => undefined);
    throw new BodyTooLargeError(maxBytes);
  }
  const reader = body.getReader();
  const onAbort = () => {
    // ast-grep-ignore: no-silent-catch
    reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await (signal === undefined ? reader.read() : untilAbort(reader.read(), signal));
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new BodyTooLargeError(maxBytes);
      chunks.push(value);
    }
  } catch (error) {
    // ast-grep-ignore: no-silent-catch
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  return concat(chunks, total);
}
