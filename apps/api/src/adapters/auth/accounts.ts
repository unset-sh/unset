// Deleting the caller's unset.sh account through Better Auth's own `deleteUser` (better-auth 1.7.25
// dist/api/routes/update-user.mjs), whose `beforeDelete` runs the erasure (better-auth.ts). No Better Auth type
// leaves this file.
import { APIError } from "better-auth/api";
import { ErasureIncomplete } from "../../domains/account/erasure.ts";
import type { AccountsPort } from "../../modules/account/contracts.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { Auth } from "./better-auth.ts";

const codeOf = (error: unknown): unknown =>
  error instanceof APIError ? (error.body as { code?: unknown } | undefined)?.code : undefined;

export function createAccounts(auth: Auth, log: Logger): AccountsPort {
  return {
    async delete(headers) {
      try {
        // No password and no token: the session's freshness is the check (`freshAge`, better-auth.ts).
        await auth.api.deleteUser({ headers, body: {} });
        return "ok";
      } catch (error) {
        // `deleteUser` answers a session older than `freshAge` with SESSION_EXPIRED (update-user.mjs), where the
        // session list answers SESSION_NOT_FRESH; both mean the member signs in again first.
        if (codeOf(error) === "SESSION_EXPIRED") return "sign_in_again";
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
