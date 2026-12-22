// The last question before a request that writes to a member's PDS leaves: may it still? The OAuth library renews the
// token first, which can take seconds, and sends a request again with a new DPoP nonce (@atproto/oauth-client 0.11.1
// dist/oauth-session.js and dist/fetch-dpop.js), so the question is asked in the fetch the library sends with, each time.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Fetch } from "../../egress/index.ts";

export type LastCheck = ReturnType<typeof createLastCheck>;

export function createLastCheck() {
  const asked = new AsyncLocalStorage<() => Promise<void>>();
  return {
    /** Runs `request`; `mayWrite` is asked for each writing request it sends, and throws when that one may not go. */
    before: <T>(mayWrite: () => Promise<void>, request: () => Promise<T>): Promise<T> => asked.run(mayWrite, request),
    /** Runs `renewal`, whose own requests write nothing to the member's PDS. */
    notFor: <T>(renewal: () => T): T => asked.exit(renewal),
    fetch:
      (send: Fetch): Fetch =>
      async (input, init) => {
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        if (!isRead(method)) await asked.getStore()?.();
        return send(input, init);
      },
  };
}

/** Whether an HTTP request with this method only reads. */
export const isRead = (method = "GET"): boolean => ["GET", "HEAD"].includes(method.toUpperCase());
