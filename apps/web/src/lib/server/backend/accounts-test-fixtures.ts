import { createBackendAccounts } from "./accounts.ts";

export const TOKEN = "s".repeat(32);
export const deadline = () => AbortSignal.timeout(5000);
export const problem = (status: number, code: string) => ({ type: "about:blank", title: "x", status, code });

/** What Bun's fetch throws when no server takes the connection (1.5.0): nothing was sent. */
export const unreachable = () =>
  Object.assign(new TypeError("synthetic backend unavailable"), { code: "ECONNREFUSED" });

type Seen = {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
  signal: AbortSignal | null | undefined;
};

/** Accounts over a fresh response or transport failure, recording the request before answering. */
export function respondWith(reply: () => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetcher = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({
        url: input instanceof Request ? input.url : input.toString(),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
        signal: init?.signal,
      });
      return reply();
    },
    { preconnect: fetch.preconnect },
  ) satisfies typeof fetch;
  return { accounts: createBackendAccounts({ url: "http://backend.internal:3000", fetcher }), seen };
}

/** Accounts over a JSON answer, or a bodyless answer when `body` is absent. */
export function over(status: number, body?: unknown) {
  return respondWith(() =>
    body === undefined
      ? new Response(null, { status })
      : Response.json(body, {
          status,
          headers: { "content-type": status >= 400 ? "application/problem+json" : "application/json" },
        }),
  );
}
