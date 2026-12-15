// A member's unset.sh sessions that have not expired, as backend_auth: the chat door's lookups must name one of them
// (domains/chat/door-ask.ts). Better Auth's own listSessions needs the caller's headers, which the door has not got.
import { and, eq, gt, sql } from "drizzle-orm";
import type { LiveSessions } from "../../domains/chat/door-ask.ts";
import type { AuthDatabase } from "./database.ts";
import { session } from "@unset-sh/db/auth-schema";

export function createLiveSessions(database: AuthDatabase): LiveSessions {
  return async (did) => {
    const rows = await database.db
      .select({ id: session.id, createdAt: session.createdAt })
      .from(session)
      .where(and(eq(session.did, did), gt(session.expiresAt, sql`now()`)));
    return rows;
  };
}
