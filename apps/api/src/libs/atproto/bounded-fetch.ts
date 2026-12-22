// What @atproto is spared of a response (GHSA-mrhx-c7xc-m3w5). Those libraries read a body and then validate it with zod
// 3, which builds one issue per failing array element and has no fixed 3.x release. So a body over 1 MiB, or JSON nested
// too deep to walk, is refused before any parse. Everything else about the request is the egress guard's, whose fetch
// this wraps: the deadline, the abort, the addresses.
import { BodyTooLargeError, readCapped } from "@unset-sh/server-kit";
import { nestedTooDeep } from "../../shared/json-depth.ts";
import { type Fetch, NetGuardError } from "../egress/index.ts";

/** An answer whose JSON is nested too deep to walk. */
export class NestedTooDeepError extends Error {
  constructor() {
    super("The answer is nested too deep");
    this.name = "NestedTooDeepError";
  }
}

/** One mebibyte, the same response cap libraryFetch asks the egress guard for. */
export const ATPROTO_RESPONSE_MAX_BYTES = 1024 * 1024;

/**
 * `guarded` with a 1 MiB response cap and a bound on how deep its JSON is nested. The body is returned unparsed. Over
 * the cap, whether this or the guard finds it, the call throws `BodyTooLargeError`.
 */
export function boundAtprotoFetch(guarded: Fetch): Fetch {
  return async (input, init) => {
    try {
      const response = await guarded(input, init);
      if (response.body === null) return response;
      const bytes = await readCapped(response, ATPROTO_RESPONSE_MAX_BYTES);
      if (nestedTooDeep(bytes)) throw new NestedTooDeepError();
      const { status, statusText, headers } = response;
      return new Response(bytes, { status, statusText, headers });
    } catch (error) {
      if (!(error instanceof NetGuardError) || error.code !== "egress.too_large") throw error;
      throw new BodyTooLargeError(ATPROTO_RESPONSE_MAX_BYTES);
    }
  };
}
