// Deleting the caller's unset.sh account through Better Auth's own `deleteUser`, whose `beforeDelete` runs the erasure
// (better-auth.ts). No Better Auth type leaves this file. The account route checks the member's fresh confirmation
// first (`PasskeysPort.gate`); that is the proof, in place of Better Auth's one-day `freshAge`. So this calls
// `deleteUser` with a delete token, the plugin's own way past `freshAge` (the verification row
// `delete-account-<token>` whose value is the user's id), minted here for this one call and never sent anywhere.
import { randomBytes } from "node:crypto";
import { APIError } from "better-auth/api";
import { ErasureIncomplete } from "../../domains/account/erasure.ts";
import { parseDid } from "../../domains/identity/index.ts";
import type { AccountsPort } from "../../modules/account/contracts.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import { liveSessionsOf } from "./atproto-plugin.ts";
import { type Auth, keepVerification } from "./better-auth.ts";

/** Long enough for the one call it is minted for; the erasure runs after the token is used up. */
const DELETE_TOKEN_S = 60;
/** How long ending a grant that landed during the deletion may take; the session sweep ends one it did not. */
const LEFT_GRANT_MS = 10_000;

export function createAccounts(auth: Auth, grant: Pick<Grant, "endIfLast">, log: Logger): AccountsPort {
  /**
   * A sign-in may store its grant after the erasure ended the old one, and lose its session with the user. This waits
   * for that sign-in, then ends its grant, unless it went on as a new account with a session of its own.
   */
  async function endGrantLeft(value: unknown): Promise<void> {
    const did = typeof value === "string" ? parseDid(value) : null;
    if (did === null) return;
    const { internalAdapter } = await auth.$context;
    await grant.endIfLast(did, () => liveSessionsOf(internalAdapter, did), AbortSignal.timeout(LEFT_GRANT_MS));
  }
  return {
    async delete(headers) {
      const found = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
      if (found === null) return "no_session";
      const token = randomBytes(32).toString("base64url");
      await keepVerification((await auth.$context).internalAdapter, {
        identifier: `delete-account-${token}`,
        value: found.user.id,
        expiresAt: new Date(Date.now() + DELETE_TOKEN_S * 1000),
      });
      try {
        await auth.api.deleteUser({ headers, body: { token } });
        // The account is gone either way: endIfLast logs a failure, and the session sweep ends the grant later.
        // ast-grep-ignore: no-silent-catch
        await endGrantLeft((found.session as { did?: unknown }).did).catch(() => undefined);
        return "ok";
      } catch (error) {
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
