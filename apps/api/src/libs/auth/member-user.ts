// A member's unset.sh user id from their DID, as backend_auth: the notification list is keyed by user id, and a
// follow request names its recipient by DID only.
import { and, count, eq } from "drizzle-orm";
import type { AuthHeld } from "../../domains/account/export.ts";
import type { AuthDatabase } from "./database.ts";
import { PROVIDER_ID } from "./atproto-plugin.ts";
import { account, oauthConsent, passkey, twoFactor, user } from "@unset-sh/db/auth-schema";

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
      .select({
        email: user.securityEmail,
        verifiedAt: user.securityEmailVerifiedAt,
      })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    return row?.verifiedAt == null || row.verifiedAt > provenBy ? null : row.email;
  };
}

/** When the member first signed in to unset.sh (their user's creation), or null for an account that never did. */
export function createMemberJoined(database: AuthDatabase) {
  return async (did: string): Promise<Date | null> => {
    const [row] = await database.db
      .select({ createdAt: user.createdAt })
      .from(account)
      .innerJoin(user, eq(user.id, account.userId))
      .where(and(eq(account.providerId, PROVIDER_ID), eq(account.accountId, did)))
      .limit(1);
    return row?.createdAt ?? null;
  };
}

/** Whether the member has an unset.sh passkey or a proven authenticator app. */
export function createStrongSignIn(database: AuthDatabase) {
  const userOf = createMemberUser(database);
  return async (did: string): Promise<boolean> => {
    const userId = await userOf(did);
    if (userId === null) return false;
    const [keys] = await database.db.select({ n: count() }).from(passkey).where(eq(passkey.userId, userId));
    if ((keys?.n ?? 0) > 0) return true;
    const [app] = await database.db
      .select({ n: count() })
      .from(twoFactor)
      .where(and(eq(twoFactor.userId, userId), eq(twoFactor.verified, true)));
    return (app?.n ?? 0) > 0;
  };
}

/** What the auth tables keep about a member, for their data export: never a secret, a key or a token. */
export function createAuthExport(database: AuthDatabase) {
  return async (userId: string): Promise<AuthHeld | null> => {
    const [found] = await database.db.select().from(user).where(eq(user.id, userId)).limit(1);
    if (found === undefined) return null;
    const [keys, apps, consents] = await Promise.all([
      database.db
        .select({ name: passkey.name, createdAt: passkey.createdAt, backedUp: passkey.backedUp })
        .from(passkey)
        .where(eq(passkey.userId, userId))
        .orderBy(passkey.createdAt),
      database.db
        .select({ n: count() })
        .from(twoFactor)
        .where(and(eq(twoFactor.userId, userId), eq(twoFactor.verified, true))),
      database.db
        .select({
          clientId: oauthConsent.clientId,
          scopes: oauthConsent.scopes,
          createdAt: oauthConsent.createdAt,
          updatedAt: oauthConsent.updatedAt,
        })
        .from(oauthConsent)
        .where(eq(oauthConsent.userId, userId))
        .orderBy(oauthConsent.createdAt),
    ]);
    const { legalTerms: terms, legalPrivacy: privacy, legalAcceptedAt: at } = found;
    return {
      joinedAt: found.createdAt,
      agreed: terms === null || privacy === null || at === null ? null : { terms, privacy, at },
      emailCheckedAt: found.emailCheckedAt,
      securityEmail:
        found.securityEmail === null
          ? null
          : { address: found.securityEmail, verifiedAt: found.securityEmailVerifiedAt },
      authenticatorApp: (apps[0]?.n ?? 0) > 0,
      passkeys: keys,
      agentConsents: consents,
    };
  };
}
