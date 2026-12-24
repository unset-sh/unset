// What @atproto is spared of a response (GHSA-mrhx-c7xc-m3w5). Those libraries read a body and then validate it with zod
// 3, which builds one issue per failing array element and has no fixed 3.x release. So a body over 1 MiB, or JSON nested
// too deep to walk, is refused before any parse; only a member's picture may be larger. Everything else about the request is the egress guard's, whose fetch
// this wraps: the deadline, the abort, the addresses.
import { BodyTooLargeError, readCapped } from "@unset-sh/server-kit";
import { nestedTooDeep } from "../../utils/json-depth.ts";
import { type Fetch, NetGuardError, PICTURE_READ_BYTES } from "../egress/index.ts";
import { readsPicture } from "../egress/library-fetch.ts";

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
async function bounded(response: Response, maxBytes = ATPROTO_RESPONSE_MAX_BYTES): Promise<Response> {
  if (response.body === null) return response;
  const bytes = await readCapped(response, maxBytes);
  if (nestedTooDeep(bytes)) throw new NestedTooDeepError();
  const { status, statusText, headers } = response;
  return new Response(bytes, { status, statusText, headers });
}

/** `guarded` with each good answer held to `most` for its call, and any other to 1 MiB. */
const bound =
  (guarded: Fetch, most: (...call: Parameters<Fetch>) => number): Fetch =>
  async (...call) => {
    const maxBytes = most(...call);
    try {
      const response = await guarded(...call);
      return await bounded(response, response.ok ? maxBytes : ATPROTO_RESPONSE_MAX_BYTES);
    } catch (error) {
      if (!(error instanceof NetGuardError) || error.code !== "egress.too_large") throw error;
      throw new BodyTooLargeError(maxBytes);
    }
  };

/**
 * `guarded` with a 1 MiB response cap and a bound on how deep its JSON is nested. The body is returned unparsed. Over
 * the cap, whether this or the guard finds it, the call throws `BodyTooLargeError`.
 */
export const boundAtprotoFetch = (guarded: Fetch): Fetch => bound(guarded, () => ATPROTO_RESPONSE_MAX_BYTES);

/**
 * The same for a member's own session, which also reads the pictures in their space: a good answer to that one call may
 * be as large as a picture's (PICTURE_READ_BYTES), as libraryFetch lets it be. It is held to the same depth, as a server
 * can answer JSON there too.
 */
export const boundMemberFetch = (guarded: Fetch): Fetch =>
  bound(guarded, (...call) => (readsPicture(...call) ? PICTURE_READ_BYTES : ATPROTO_RESPONSE_MAX_BYTES));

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
