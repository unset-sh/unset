// Response limits for the fetch handed to @atproto (GHSA-mrhx-c7xc-m3w5). Those libraries read a response and then
// validate it with zod 3, which builds one issue per failing array element and has no fixed 3.x release. This wraps
// the egress fetch the OAuth client already uses. It is not a second HTTP client. A body over 1 MiB is refused
// before any parse, and a call with no deadline still ends.
import type { Fetch } from "../egress/index.ts";

/** One mebibyte, the same response cap libraryFetch asks the egress guard for. */
export const ATPROTO_RESPONSE_MAX_BYTES = 1024 * 1024;

/** Every call ends within this time. A caller signal can abort sooner and cannot extend it. Matches libraryFetch. */
export const ATPROTO_FETCH_TIMEOUT_MS = 10_000;

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/** The body was larger than ATPROTO_RESPONSE_MAX_BYTES. The message carries no response bytes. */
export class AtprotoResponseTooLargeError extends Error {
  constructor() {
    super("atproto response exceeds 1 MiB");
    this.name = "AtprotoResponseTooLargeError";
  }
}

function callerSignal(input: string | URL | Request, init?: RequestInit): AbortSignal | undefined {
  if (init?.signal) return init.signal;
  // @atproto calls fetch with a Request. That signal cancels the call; it is not a time limit.
  if (input instanceof Request) return input.signal;
  return undefined;
}

function declaredLength(response: Response): number | undefined {
  const raw = response.headers.get("content-length");
  if (raw === null || !/^\d+$/.test(raw)) return undefined;
  const length = Number(raw);
  return Number.isSafeInteger(length) ? length : undefined;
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

/** Rejects when `signal` aborts. `work` stays observed, so a late rejection is not an unhandled one. */
function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(signal.reason instanceof Error ? signal.reason : new Error("AbortError"));
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", fail));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
}

async function readCapped(response: Response, signal: AbortSignal): Promise<Response> {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("AbortError");
  const body = response.body;
  if (body === null) return response;
  const declared = declaredLength(response);
  if (declared !== undefined && declared > ATPROTO_RESPONSE_MAX_BYTES) {
    // A body being refused is cancelled; a cancel that fails changes nothing.
    // ast-grep-ignore: no-silent-catch
    await body.cancel().catch(() => undefined);
    throw new AtprotoResponseTooLargeError();
  }
  const reader = body.getReader();
  const onAbort = () => {
    // ast-grep-ignore: no-silent-catch
    reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await untilAbort(reader.read(), signal);
      if (done) break;
      total += value.byteLength;
      if (total > ATPROTO_RESPONSE_MAX_BYTES) throw new AtprotoResponseTooLargeError();
      chunks.push(value);
    }
  } catch (error) {
    // ast-grep-ignore: no-silent-catch
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  const bytes = concat(chunks, total);
  return new Response(NULL_BODY_STATUSES.has(response.status) ? null : bytes, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * `fetch` with a 1 MiB response cap and a deadline. A caller signal still aborts the call; the deadline is what
 * ends it when that signal is only cancellation, or when the caller passed none. The body is counted and then
 * returned unparsed. Over the cap, this throws and the caller's `response.json()` never runs.
 */
export function boundAtprotoFetch(guarded: Fetch, timeoutMs = ATPROTO_FETCH_TIMEOUT_MS): Fetch {
  return async (input, init) => {
    const caller = callerSignal(input, init);
    const timeout = new AbortController();
    const timer = setTimeout(() => {
      timeout.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    }, timeoutMs);
    const signal = caller === undefined ? timeout.signal : AbortSignal.any([caller, timeout.signal]);
    try {
      const response = await untilAbort(guarded(input, { ...init, signal }), signal);
      return await readCapped(response, signal);
    } finally {
      clearTimeout(timer);
    }
  };
}
