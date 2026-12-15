// The member's unset.sh passkey as the unlock of their chat on unset.cc (one passkey). The chat page asks for it
// through WebAuthn Related Origin Requests (web's /.well-known/webauthn), so the assertion names unset.sh's rpId but
// the chat origin. It is verified here, against the passkey Better Auth keeps, with @simplewebauthn/server as the
// plugin does, but expecting only the chat origin: adding that origin to the plugin's own list would let a chat
// assertion count as an unset.sh step-up.
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { and, eq } from "drizzle-orm";
import type { CheckUnsetPasskey } from "../../domains/chat/door-ask.ts";
import { PROVIDER_ID } from "./atproto-plugin.ts";
import type { AuthDatabase } from "./database.ts";
import { account, passkey } from "@unset-sh/db/auth-schema";

export function createChatUnlock(database: AuthDatabase, rp: { chatOrigin: string; rpId: string }): CheckUnsetPasskey {
  return async (did, challenge, assertion) => {
    const id = assertion.id;
    if (typeof id !== "string") return null;
    const [stored] = await database.db
      .select({
        id: passkey.id,
        publicKey: passkey.publicKey,
        counter: passkey.counter,
        transports: passkey.transports,
      })
      .from(passkey)
      .innerJoin(account, eq(account.userId, passkey.userId))
      .where(and(eq(passkey.credentialID, id), eq(account.providerId, PROVIDER_ID), eq(account.accountId, did)))
      .limit(1);
    if (stored === undefined) return null;
    let verified;
    try {
      verified = await verifyAuthenticationResponse({
        response: assertion as unknown as Parameters<typeof verifyAuthenticationResponse>[0]["response"],
        expectedChallenge: challenge,
        expectedOrigin: rp.chatOrigin,
        expectedRPID: rp.rpId,
        credential: {
          id,
          publicKey: new Uint8Array(Buffer.from(stored.publicKey, "base64")),
          counter: stored.counter,
          ...(stored.transports ? { transports: stored.transports.split(",") as never } : {}),
        },
        requireUserVerification: true,
      });
    } catch {
      return null;
    }
    if (!verified.verified) return null;
    // Moved only from the counter read, so two uses of one assertion cannot both pass.
    const moved = await database.db
      .update(passkey)
      .set({ counter: verified.authenticationInfo.newCounter })
      .where(and(eq(passkey.id, stored.id), eq(passkey.counter, stored.counter)))
      .returning({ id: passkey.id });
    return moved.length === 1 ? id : null;
  };
}
