// Every Matrix client-server request the page's own client makes in these end-to-end tests, read off the client's
// fetch (matrix-js-sdk 43.0.0 FetchHttpApi opts.fetchFn, which the Rust crypto's requests use too). The test harness's
// own calls (ticket sign-in, the checks it reads) go around it. Each is held against the edge's allowlist
// (deploy/services/synapse/client-allowlist.json): a call the page makes that the edge would refuse fails the suite.
// MATRIX_CALLS_OUT=<file> appends each call, as "METHOD /path", to that file, to rebuild the list from evidence.
import { appendFileSync } from "node:fs";
import type { MatrixClient } from "matrix-js-sdk/lib/matrix.js";
import { allowed } from "../../../deploy/services/synapse/client-routes.ts";

const unlisted = new Set<string>();

/** Records `client`'s requests from now on. */
export function watchMatrix(client: MatrixClient): void {
  const opts = client.http.opts as { fetchFn?: typeof fetch };
  const next = opts.fetchFn ?? globalThis.fetch;
  opts.fetchFn = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    if (/^\/_(matrix|synapse)\//u.test(url.pathname)) {
      if (process.env.MATRIX_CALLS_OUT) appendFileSync(process.env.MATRIX_CALLS_OUT, `${method} ${url.pathname}\n`);
      if (!allowed(method, url.pathname)) unlisted.add(`${method} ${url.pathname}`);
    }
    return next(input, init);
  }, next);
}

/** The calls the edge would refuse; empty when the allowlist covers the page. */
export const refusedCalls = (): string[] => [...unlisted];
