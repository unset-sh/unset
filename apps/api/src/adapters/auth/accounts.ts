// Deleting the caller's unset.sh account through Better Auth's own `deleteUser` (better-auth 1.7.25
// dist/api/routes/update-user.mjs), whose `beforeDelete` runs the erasure (better-auth.ts). No Better Auth type
// leaves this file.
// The account route checks the member's fresh confirmation first (`PasskeysPort.gate`); that is the proof, in place of
// Better Auth's one-day `freshAge`. So this calls `deleteUser` with a delete token, the plugin's own way past
// `freshAge` (`deleteUserWithToken`: the verification row `delete-account-<token>` whose value is the user's id),
// minted here for this one call and never sent anywhere.
import { randomBytes } from "node:crypto";
import { APIError } from "better-auth/api";
import { ErasureIncomplete } from "../../domains/account/erasure.ts";
import type { AccountsPort } from "../../modules/account/contracts.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { Auth } from "./better-auth.ts";

/** Long enough for the one call it is minted for; the erasure runs after the token is used up. */
const DELETE_TOKEN_S = 60;

export function createAccounts(auth: Auth, log: Logger): AccountsPort {
  return {
    async delete(headers) {
      const found = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
      if (found === null) return "no_session";
      const token = randomBytes(32).toString("base64url");
      await (
        await auth.$context
      ).internalAdapter.createVerificationValue({
        identifier: `delete-account-${token}`,
        value: found.user.id,
        expiresAt: new Date(Date.now() + DELETE_TOKEN_S * 1000),
      });
      try {
        await auth.api.deleteUser({ headers, body: { token } });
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
