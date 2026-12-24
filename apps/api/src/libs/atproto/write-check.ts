// The last question before a write leaves for a PDS. The OAuth library may renew a member's credentials before it sends
// a request, and sends one again with a new nonce or token (@atproto/oauth-client 0.11.1 oauth-session.js,
// fetch-dpop.js). What allowed the write can end meanwhile, so it is asked for here, under the library, each time.
import { AsyncLocalStorage } from "node:async_hooks";
import type { OAuthSession } from "@atproto/oauth-client";
import type { Fetch } from "../egress/index.ts";

/** Throws when the write may not be sent. */
type MayWrite = () => Promise<void>;
type Session = Pick<OAuthSession, "fetchHandler">;

const asked = new AsyncLocalStorage<MayWrite>();

/** `send`, whose requests that write to a PDS each ask `mayWrite` first. */
export const askingToWrite = <T>(mayWrite: MayWrite, send: () => Promise<T>): Promise<T> => asked.run(mayWrite, send);

/** `session`, each of whose requests that write asks `mayWrite` as it leaves, the library's own second sends included. */
export const sessionAsking = (session: Session, mayWrite: MayWrite): Session => ({
  fetchHandler: (path, init) => askingToWrite(mayWrite, () => session.fetchHandler(path, init)),
});

/**
 * The fetch under the OAuth library. It asks for XRPC calls alone (https://atproto.com/specs/xrpc: the path is `/xrpc/`
 * and the method's name): a renewal that has spent its refresh token must go on, or the member's sign-in is lost.
 */
export const writeCheckedFetch =
  (send: Fetch): Fetch =>
  async (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    if (pathname.startsWith("/xrpc/") && !["GET", "HEAD"].includes(method.toUpperCase())) await asked.getStore()?.();
    return send(input, init);
  };
