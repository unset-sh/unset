import { treaty } from "@elysia/eden";
import type { Routes } from "@unset-sh/api/app";
import { requestIdHeaders } from "@unset-sh/server-kit";
import type { DefaultMetadata, DefaultSingleton, Elysia } from "elysia";

export type Api = Routes;
/** What a route answers with `Status`, as its own type says. */
export type Answer<
  Route extends { response: unknown },
  Status extends keyof Route["response"] = 200 & keyof Route["response"],
> = Route["response"][Status];
/** What Eden types its calls from: the server's routes in web's own Elysia, the copy Eden also uses. */
export type ServerApp = Elysia<"", "local", DefaultSingleton, Elysia["~Definitions"], DefaultMetadata, Routes>;
export type BackendClient = ReturnType<typeof createBackendClient>;

/** PEM text for mutual TLS with backend: web's client certificate and key, and the CA that signed backend's. */
export type BackendTls = {
  readonly cert: string;
  readonly key: string;
  readonly ca: string;
};

/** `fetch` that shows web's certificate and trusts only `tls.ca` for backend's, with the host name still checked. */
export function mutualTlsFetch(tls: BackendTls, base: typeof fetch = fetch): typeof fetch {
  const withTls = (input: RequestInfo | URL, init?: BunFetchRequestInit) =>
    base(input, { ...init, tls: { cert: tls.cert, key: tls.key, ca: tls.ca } });
  return Object.assign(withTls, { preconnect: base.preconnect });
}

/** `fetch` that tells backend which of web's requests a call belongs to, so both logs name the same request id. */
export function requestIdFetch(requestId: () => string | undefined, base: typeof fetch = fetch): typeof fetch {
  const withId = (input: RequestInfo | URL, init?: BunFetchRequestInit) => {
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(requestIdHeaders(requestId()))) headers.set(name, value);
    return base(input, { ...init, headers });
  };
  return Object.assign(withId, { preconnect: base.preconnect });
}

/** Methods Bun's `fetch` sends again by itself when a reused connection closes before the answer. */
const RESENT = new Set(["PUT", "DELETE"]);

/** Nothing was sent: no server took the connection, or its name has no address. */
const UNSENT = new Set(["ECONNREFUSED", "ENOTFOUND"]);

/** A change whose answer was lost: it may have been done. */
export class LostAnswer extends Error {}

/**
 * `fetch` that says of a change whose answer is lost that nobody can tell whether it was done, as when an API process
 * dies on it. Calling it failed would have the member do it twice.
 */
export function lostAnswerFetch(base: typeof fetch = fetch): typeof fetch {
  const told = async (input: RequestInfo | URL, init?: BunFetchRequestInit) => {
    try {
      return await base(input, init);
    } catch (cause) {
      const method = init?.method?.toUpperCase() ?? "GET";
      const { code } = cause as { readonly code?: unknown };
      if (method === "GET" || method === "HEAD" || (typeof code === "string" && UNSENT.has(code))) throw cause;
      throw new LostAnswer("the answer to a change was lost", { cause });
    }
  };
  return Object.assign(told, { preconnect: base.preconnect });
}

/**
 * `fetch` that sends each write once: a write whose answer is lost may have been done, and a second one could be refused
 * or undo a newer change. Bun resends only on a reused connection (docs/runtime/networking/fetch.mdx, 1.5.0) and has no
 * switch for that alone, so a PUT or DELETE takes a connection of its own.
 */
export function sentOnceFetch(base: typeof fetch = fetch): typeof fetch {
  const once = (input: RequestInfo | URL, init?: BunFetchRequestInit) =>
    base(input, RESENT.has(init?.method?.toUpperCase() ?? "") ? { ...init, keepalive: false } : init);
  return Object.assign(once, { preconnect: base.preconnect });
}

export function createBackendClient(options: {
  readonly url: string;
  readonly tls?: BackendTls;
  readonly fetcher?: typeof fetch;
  readonly requestId?: () => string | undefined;
}) {
  const plain = sentOnceFetch(options.fetcher);
  const base = options.requestId === undefined ? plain : requestIdFetch(options.requestId, plain);
  const fetcher = lostAnswerFetch(options.tls === undefined ? base : mutualTlsFetch(options.tls, base));
  const api = treaty<ServerApp>(options.url, {
    fetcher,
    // Eden turns any string that looks like a date into a Date, a display name included, unless told not to.
    parseDate: false,
  });
  const as = (token: string, deadline: AbortSignal) => ({
    headers: { authorization: `Bearer ${token}` },
    fetch: { signal: deadline },
  });

  return { api, fetcher, url: options.url, as };
}
