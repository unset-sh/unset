// A member's unset.sh user id from their DID, as backend_auth: the notification list is keyed by user id, and a
// follow request names its recipient by DID only.
import { and, eq } from "drizzle-orm";
import type { AuthDatabase } from "./database.ts";
import { PROVIDER_ID } from "./atproto-plugin.ts";
import { account } from "./schema.ts";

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
