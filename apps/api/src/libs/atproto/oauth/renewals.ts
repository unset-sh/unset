// The time a renewal of a token set gets. A refresh token works once: from the moment it is sent until the new set is
// stored, stopping loses the member's login. So a process that is told to stop sends no more of them and waits for the
// ones it sent, and every step after the sending has a limit (docs/libs.md, "Sign-in lock", has the timeline).
import { AsyncLocalStorage } from "node:async_hooks";
import type { Fetch } from "../../egress/index.ts";
import { NetGuardError } from "../../egress/index.ts";

/** Storing the new set ends this long after the renewal took the account's lock: another replica waits 10 s for it. */
const STORE_WITHIN_MS = 9_000;
/** After a slow server, storing still gets this long, though another replica may then give up waiting. */
const STORE_AT_LEAST_MS = 4_000;
/** Revoking a set that could not be stored: nobody holds it, so this is only tidying up. */
const REVOKE_WITHIN_MS = 2_000;

/**
 * How long a process that renews may take to stop: the longest renewal once its refresh token is sent (10 s for the
 * server, then the limits above, and the statement that deletes a set that could not be stored: 18 s), with some room.
 * Its container gets 30 s before it is killed (deploy/services/unset/compose.yaml).
 */
export const STOP_WITHIN_MS = 20_000;

type Renewal = {
  /** Whether the account's lock is held at this moment. */
  readonly stillHeld: () => Promise<boolean>;
  readonly since: number;
  readonly ended: PromiseWithResolvers<void>;
  /** When storing gives up, once the server has answered with a new set. */
  storeUntil: number | undefined;
};

export function createRenewals() {
  const current = new AsyncLocalStorage<Renewal>();
  const spending = new Set<Renewal>();
  let stopping = false;
  return {
    /** `work` as the OAuth library runs it under an account's lock: it reads the token set and may renew it. */
    under:
      <T>(work: () => T | PromiseLike<T>) =>
      async (stillHeld: () => Promise<boolean>): Promise<T> => {
        const renewal = {
          stillHeld,
          since: performance.now(),
          ended: Promise.withResolvers<void>(),
          storeUntil: undefined,
        };
        try {
          return await current.run(renewal, async () => work());
        } finally {
          spending.delete(renewal);
          renewal.ended.resolve();
        }
      },
    /** The library's fetch. Under the lock it only renews, and only a POST there spends or revokes a token. */
    fetch:
      (send: Fetch): Fetch =>
      async (input, init) => {
        const renewal = current.getStore();
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        if (renewal === undefined || method !== "POST") return send(input, init);
        if (renewal.storeUntil !== undefined) {
          const left = Math.max(1, Math.ceil(renewal.storeUntil + REVOKE_WITHIN_MS - performance.now()));
          return send(input, { ...init, signal: AbortSignal.timeout(left) });
        }
        // The token is unspent, so this reads as a server that did not answer: the next request tries again.
        if (stopping) throw new NetGuardError("egress.timeout");
        // Counted before the question, so a stop that comes meanwhile waits for the answer too.
        spending.add(renewal);
        // Whoever has the lock by now may have spent this token, and a server that sees it twice ends the whole grant.
        if (!(await renewal.stillHeld())) throw new NetGuardError("egress.timeout");
        return send(input, init);
      },
    /** When the renewal under way must have stored its new set, on `performance.now()`'s clock. */
    storeUntil(): number {
      const renewal = current.getStore();
      const now = performance.now();
      const until = Math.max((renewal?.since ?? now) + STORE_WITHIN_MS, now + STORE_AT_LEAST_MS);
      if (renewal !== undefined) renewal.storeUntil = until;
      return until;
    },
    /** For a process told to stop: no refresh token is sent from here on; resolves once those sent are settled. */
    async finish(): Promise<void> {
      stopping = true;
      await Promise.all([...spending].map((renewal) => renewal.ended.promise));
    },
  };
}
