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

/** `response` with its body read under the cap and checked for depth, unparsed. */
async function bounded(response: Response): Promise<Response> {
  if (response.body === null) return response;
  const bytes = await readCapped(response, ATPROTO_RESPONSE_MAX_BYTES);
  if (nestedTooDeep(bytes)) throw new NestedTooDeepError();
  const { status, statusText, headers } = response;
  return new Response(bytes, { status, statusText, headers });
}

/**
 * `guarded` with a 1 MiB response cap and a bound on how deep its JSON is nested. The body is returned unparsed. Over
 * the cap, whether this or the guard finds it, the call throws `BodyTooLargeError`.
 */
export function boundAtprotoFetch(guarded: Fetch): Fetch {
  return async (input, init) => {
    try {
      return await bounded(await guarded(input, init));
    } catch (error) {
      if (!(error instanceof NetGuardError) || error.code !== "egress.too_large") throw error;
      throw new BodyTooLargeError(ATPROTO_RESPONSE_MAX_BYTES);
    }
  };
}

/**
 * `guarded` for a file. A good answer is the file's own bytes, under the cap `guarded` has. Any other is JSON the client
 * parses, so it is held to the same bounds as every other answer.
 */
export function boundFileFetch(guarded: Fetch): Fetch {
  return async (input, init) => {
    const response = await guarded(input, init);
    return response.ok ? response : bounded(response);
  };
}
