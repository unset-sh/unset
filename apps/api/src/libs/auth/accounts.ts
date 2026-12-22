// Deleting the caller's unset.sh account through Better Auth's own `deleteUser`, whose `beforeDelete` runs the erasure
// (better-auth.ts). No Better Auth type leaves this file. The account route checks the member's fresh confirmation
// first (`PasskeysPort.gate`); that is the proof, in place of Better Auth's one-day `freshAge`. So this calls
// `deleteUser` with a delete token, the plugin's own way past `freshAge` (the verification row
// `delete-account-<token>` whose value is the user's id), minted here for this one call and never sent anywhere.
import { randomBytes } from "node:crypto";
import { APIError } from "better-auth/api";
import { ErasureIncomplete } from "../../domains/account/erasure.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { AccountsPort } from "../../modules/account/contracts.ts";
import type { Logger } from "../../shared/log/index.ts";
import { type Auth, keepVerification } from "./better-auth.ts";

/** Long enough for the one call it is minted for; the erasure runs after the token is used up. */
const DELETE_TOKEN_S = 60;

/**
 * `alone` runs one deletion at a time for a DID, and no sign-in beside it, until the user is gone: a second deletion
 * then finds no session, and a sign-in makes a new account the first no longer touches. This process runs one deletion
 * at a time whoever's it is: each holds a connection of the lock pool and takes another for a plugin's stored values,
 * so as many at once as the pool has connections would wait on each other.
 */
export function createAccounts(
  auth: Auth,
  log: Logger,
  alone: <T>(did: Did, work: () => Promise<T>) => Promise<T>,
): AccountsPort {
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work, work);
    last = mine;
    return mine;
  };
  return {
    async delete(headers) {
      const found = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
      const did = parseDid(found?.session.did ?? "");
      if (found === null || did === null) return "no_session";
      let started = false;
      const remove = async () => {
        started = true;
        const token = randomBytes(32).toString("base64url");
        await keepVerification((await auth.$context).internalAdapter, {
          identifier: `delete-account-${token}`,
          value: found.user.id,
          expiresAt: new Date(Date.now() + DELETE_TOKEN_S * 1000),
        });
        await auth.api.deleteUser({ headers, body: { token } });
      };
      try {
        await inTurn(() => alone(did, remove));
        return "ok";
      } catch (error) {
        if (!started) {
          log.warn("account.erase_incomplete", { reason: "start" });
          return "failed";
        }
        if (error instanceof APIError && error.status === "UNAUTHORIZED") return "no_session";
        if (error instanceof ErasureIncomplete) {
          // The step only: no DID, user id or localpart.
          log.warn("account.erase_incomplete", { reason: error.step });
          return "failed";
        }
        throw error;
      }
    },
  };
}
