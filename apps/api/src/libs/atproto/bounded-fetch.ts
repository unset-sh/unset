// Response limits for the fetch handed to @atproto (GHSA-mrhx-c7xc-m3w5). Those libraries read a response and then
// validate it with zod 3, which builds one issue per failing array element and has no fixed 3.x release. This wraps
// the egress fetch the OAuth client already uses. It is not a second HTTP client. A body over 1 MiB is refused
// before any parse (`BodyTooLargeError`), as is JSON nested too deep to walk, and a call with no deadline still ends.
import { BodyTooLargeError, readCapped, untilAbort } from "@unset-sh/server-kit";
import { nestedTooDeep } from "../../shared/json-depth.ts";
import { type Fetch, NetGuardError } from "../egress/index.ts";

/** One mebibyte, the same response cap libraryFetch asks the egress guard for. */
export const ATPROTO_RESPONSE_MAX_BYTES = 1024 * 1024;

/** Every call ends within this time. A caller signal can abort sooner and cannot extend it. Matches libraryFetch. */
export const ATPROTO_FETCH_TIMEOUT_MS = 10_000;

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function callerSignal(input: string | URL | Request, init?: RequestInit): AbortSignal | undefined {
  if (init?.signal) return init.signal;
  // @atproto calls fetch with a Request. That signal cancels the call; it is not a time limit.
  if (input instanceof Request) return input.signal;
  return undefined;
}

async function counted(response: Response, signal: AbortSignal): Promise<Response> {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("AbortError");
  if (response.body === null) return response;
  const bytes = await readCapped(response, ATPROTO_RESPONSE_MAX_BYTES, signal);
  if (nestedTooDeep(bytes)) throw new Error("The answer is nested too deep");
  return new Response(NULL_BODY_STATUSES.has(response.status) ? null : bytes, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * `fetch` with a 1 MiB response cap, a bound on how deep its JSON is nested, and a deadline. A caller signal still
 * aborts the call; the deadline is what ends it when that signal is only cancellation, or when the caller passed none.
 * The body is counted and then returned unparsed. Over the cap, this throws and the caller's `response.json()` never
 * runs.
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
      return await counted(response, signal);
    } catch (error) {
      // The guard under this has the same cap and meets the body first; callers know one error for both.
      if (!(error instanceof NetGuardError) || error.code !== "egress.too_large") throw error;
      throw new BodyTooLargeError(ATPROTO_RESPONSE_MAX_BYTES);
    } finally {
      clearTimeout(timer);
    }
  };
}
