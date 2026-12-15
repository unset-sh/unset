// The runner's calls to Core (apps/api modules/plugin-calls): each a POST over HTTPS to Core's own listener, with the
// run's token as its bearer credential. The runner trusts only `ca` for Core's certificate, gives each call a deadline,
// and reads at most MAX_ANSWER bytes back. Plain HTTP only to loopback, for tests and dev.
import { readCapped, requestIdHeaders } from "@unset-sh/server-kit";
import type { Call } from "./workerd.ts";

/** How long the runner waits for Core's answer to one call: Core's own deadline plus room for the network. */
export const CALL_TIMEOUT_MS = 6_000;
const MAX_ANSWER = 1 << 20;
const unavailable = { ok: false, error: "unavailable" } as const;

export type CoreSettings = { readonly url: string; readonly ca?: string };
export type CoreCall = (token: string, call: Call, signal: AbortSignal, reqId?: string) => Promise<unknown>;

export function createCoreClient(settings: CoreSettings): CoreCall {
  const url = new URL("/plugin-calls", settings.url);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw new Error("CORE_URL must be https, or http to loopback");
  return async (token, call, signal, reqId) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]);
    try {
      const answer = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...requestIdHeaders(reqId),
        },
        body: JSON.stringify({ operation: call.operation, input: call.input }),
        signal: deadline,
        redirect: "error",
        ...(settings.ca === undefined ? {} : { tls: { ca: settings.ca } }),
      });
      return JSON.parse(new TextDecoder().decode(await readCapped(answer, MAX_ANSWER, deadline))) as unknown;
    } catch {
      return unavailable;
    }
  };
}
