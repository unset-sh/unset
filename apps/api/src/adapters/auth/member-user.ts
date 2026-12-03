// A member's unset.sh user id from their DID, as backend_auth: the notification list is keyed by user id, and a
// follow request names its recipient by DID only.
import { and, eq } from "drizzle-orm";
import type { AuthDatabase } from "./database.ts";
import { PROVIDER_ID } from "./atproto-plugin.ts";
import { account, user } from "./schema.ts";

export function createMemberUser(database: AuthDatabase) {
  return async (did: string): Promise<string | null> => {
    const [row] = await database.db
      .select({ userId: account.userId })
      .from(account)
      .where(and(eq(account.providerId, PROVIDER_ID), eq(account.accountId, did)))
      .limit(1);
    return row?.userId ?? null;
  };
}

/** The member's security email if proven no later than `provenBy`, or null: where a chat key notice also goes. */
export function createMemberEmail(database: AuthDatabase) {
  return async (userId: string, provenBy: Date): Promise<string | null> => {
    const [row] = await database.db
      .select({ email: user.securityEmail, verifiedAt: user.securityEmailVerifiedAt })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    return row?.verifiedAt == null || row.verifiedAt > provenBy ? null : row.email;
  };
}
