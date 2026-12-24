// Agents' tokens past their expiry. Better Auth 1.7.30 refuses them but never deletes them
// (https://github.com/better-auth/better-auth/issues/12794); remove this once it does.
import { and, eq, gt, lte, notExists, sql } from "drizzle-orm";
import { oauthAccessToken, oauthRefreshToken } from "@unset-sh/db/auth-schema";
import type { AuthDatabase } from "./database.ts";

/**
 * Deletes expired access tokens, then expired refresh tokens; answers how many. A refresh token waits while an access
 * token it gave out is still valid, since deleting it deletes that one too. A revoked one stays until it expires, as
 * the library ends the whole chain when it comes back; past its expiry it is refused before that check.
 */
export function createAgentTokenSweep({ db }: AuthDatabase) {
  const now = sql`now()`;
  return async (): Promise<number> => {
    const access = await db
      .delete(oauthAccessToken)
      .where(lte(oauthAccessToken.expiresAt, now))
      .returning({ id: oauthAccessToken.id });
    const stillValid = db
      .select({ one: sql`1` })
      .from(oauthAccessToken)
      .where(and(eq(oauthAccessToken.refreshId, oauthRefreshToken.id), gt(oauthAccessToken.expiresAt, now)));
    const refresh = await db
      .delete(oauthRefreshToken)
      .where(and(lte(oauthRefreshToken.expiresAt, now), notExists(stillValid)))
      .returning({ id: oauthRefreshToken.id });
    return access.length + refresh.length;
  };
}
