// A member's unset.cc chat passkeys (private chat passkey unlock, Alex 2026-12-02; .agents/artifacts/private-chat
// spike-prf.md). Each is the door's own WebAuthn credential (rpId = this origin's host, never unset.sh's), kept with
// the member's recovery key wrapped by the browser under that passkey's PRF output. What gates and what decrypts:
// - At sign-in, a ticket whose gate is `door` (the API checked only the unset.sh session, because the member has a chat
//   passkey) is redeemed only after an assertion of one of this member's passkeys verifies here (verifySignIn). Its
//   challenge is derived from the ticket's jti, which the redeem burns, so an assertion opens one ticket once.
// - That assertion also releases the passkey's wrapped key. The door never sees the PRF output, which stays in the
//   page, so neither the door nor its database can open it: only the passkey decrypts.
// - Adding a passkey needs the challenge the browser's sign-in drew (15 minutes), so it follows a fresh gate; the API
//   is told the member has one only after it is kept, and told they have none before the last one goes, so a failure
//   between the two leaves the unset.sh step-up in force.
// Verification is @simplewebauthn/server 13.3.3's, with user verification required.
// The member's unset.sh passkey unlocks too (one passkey, Alex 2026-12-08; spike-one-passkey.md): the page asks for it
// on unset.cc through Related Origin Requests, with a salt of the member's the door keeps from unset.sh. Its key and
// counter stay with the API, which verifies each of its assertions (`checkWeb`); the door keeps only its wrapped key.
// The trade-off: the door's database together with a script on unset.sh could open that key, as neither alone can.
import { createHash } from "node:crypto";
import {
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { Ticket } from "@unset-sh/chat-envelope";
import type { BrowserRow } from "./browser.ts";

/** How long the challenge a sign-in draws may add a passkey: the setup claim's time, so a key being saved still fits. */
export const REGISTER_S = 900;

export type StoredPasskey = {
  readonly credentialId: string;
  readonly localpart: string;
  /** `door`: this door's own unset.cc passkey. `web`: the member's unset.sh passkey, which the API verifies. */
  readonly rp: "door" | "web";
  /** The COSE public key; null for a `web` passkey, whose key the API keeps. */
  readonly publicKey: Uint8Array | null;
  readonly signCount: number;
  /** IV and AES-GCM ciphertext of the recovery key, made in the browser; null for a passkey without PRF. */
  readonly wrappedKey: Uint8Array | null;
};

/** A passkey as the member's Security settings list it: no key material, wrapped or not. */
export type ListedPasskey = {
  readonly id: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  /** It holds a wrapped recovery key, so it unlocks on its own; false for a passkey without PRF. */
  readonly unlocks: boolean;
  readonly rp: "door" | "web";
};

export type Passkeys = {
  find(credentialId: string): Promise<StoredPasskey | null>;
  /** The member's passkeys, oldest first. */
  list(localpart: string): Promise<ListedPasskey[]>;
  /** Deletes one passkey of the member with its wrapped key: how many they have left, or null when it is not theirs. */
  forgetOne(localpart: string, credentialId: string): Promise<number | null>;
  /** "taken" when the credential id is kept already. */
  add(passkey: StoredPasskey): Promise<"added" | "taken">;
  /** Moves the counter from `from` to `to`, noting the use; false when another sign-in moved it first. */
  count(credentialId: string, from: number, to: number): Promise<boolean>;
  /** Deletes every passkey of the member. */
  forget(localpart: string): Promise<void>;
  /** The browser's one registration challenge, replacing any before, until `seconds` pass. */
  offer(row: BrowserRow, challenge: Uint8Array, seconds: number): Promise<void>;
  /** Takes the browser's challenge, once, if it has not run out. */
  take(row: BrowserRow): Promise<Uint8Array | null>;
  /** Whether the browser holds a challenge that has not run out, leaving it for the registration that follows. */
  held(row: BrowserRow): Promise<boolean>;
  /** The member's PRF salt for their unset.sh passkey: the one kept, or `fresh`, kept now. */
  salt(localpart: string, fresh: Uint8Array): Promise<Uint8Array>;
};

/** This door as a WebAuthn relying party: its own origin and that origin's host. */
export type RelyingParty = { readonly origin: string; readonly rpId: string };

/** Tells the API whether the row's member has a chat passkey (apps/api POST /chat-door/passkeys); true once kept. */
export type TellPasskeys = (row: BrowserRow, has: boolean) => Promise<boolean>;

/** The API's word on an unset.sh passkey assertion over `challenge` for the row's member: its credential id, or null. */
export type CheckWeb = (
  viewer: { readonly did: string; readonly sessionRef: string },
  challenge: string,
  assertion: AuthenticationResponseJSON,
) => Promise<string | null>;

export type PasskeyPorts = {
  readonly passkeys: Passkeys;
  readonly rp: RelyingParty;
  readonly tellPasskeys: TellPasskeys;
  readonly checkWeb: CheckWeb;
  readonly random: (bytes: number) => Uint8Array;
};

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** The sign-in assertion's challenge: bound to one ticket by its jti, which the page reads from the ticket too. */
export const signInChallenge = (jti: string): string =>
  b64url(createHash("sha256").update(`unset.cc chat sign-in v1\0${jti}`).digest());

/** The member's wrapped key once `assertion` verifies for one of the ticket member's passkeys; null otherwise. */
export async function verifySignIn(
  ports: Pick<PasskeyPorts, "passkeys" | "rp" | "checkWeb">,
  ticket: Ticket,
  assertion: AuthenticationResponseJSON,
): Promise<{ readonly wrappedKey: Uint8Array | null } | null> {
  const stored = await ports.passkeys.find(assertion.id);
  if (stored === null || stored.localpart !== ticket.localpart) return null;
  if (stored.rp === "web" || stored.publicKey === null) {
    const viewer = { did: ticket.did, sessionRef: ticket.sessionRef };
    const checked = await ports.checkWeb(viewer, signInChallenge(ticket.jti), assertion);
    if (checked !== stored.credentialId) return null;
    // The API moved the counter; this notes the use for the member's Security settings.
    await ports.passkeys.count(stored.credentialId, stored.signCount, stored.signCount);
    return { wrappedKey: stored.wrappedKey };
  }
  let verified;
  try {
    verified = await verifyAuthenticationResponse({
      response: assertion,
      expectedChallenge: signInChallenge(ticket.jti),
      expectedOrigin: ports.rp.origin,
      expectedRPID: ports.rp.rpId,
      credential: { id: stored.credentialId, publicKey: new Uint8Array(stored.publicKey), counter: stored.signCount },
      requireUserVerification: true,
    });
  } catch {
    return null;
  }
  if (!verified.verified) return null;
  const moved = await ports.passkeys.count(
    stored.credentialId,
    stored.signCount,
    verified.authenticationInfo.newCounter,
  );
  return moved ? { wrappedKey: stored.wrappedKey } : null;
}

export type RegisterOutcome = "added" | "expired" | "refused";

/** Keeps a new passkey for the row's member with its wrapped key, then tells the API they have one. */
export async function registerPasskey(
  ports: PasskeyPorts,
  row: BrowserRow,
  response: RegistrationResponseJSON,
  wrappedKey: Uint8Array | null,
): Promise<RegisterOutcome> {
  const challenge = await ports.passkeys.take(row);
  if (challenge === null) return "expired";
  let verified;
  try {
    verified = await verifyRegistrationResponse({
      response,
      expectedChallenge: b64url(challenge),
      expectedOrigin: ports.rp.origin,
      expectedRPID: ports.rp.rpId,
      requireUserVerification: true,
    });
  } catch {
    return "refused";
  }
  const credential = verified.registrationInfo?.credential;
  if (!verified.verified || credential === undefined) return "refused";
  const added = await ports.passkeys.add({
    credentialId: credential.id,
    localpart: row.localpart,
    rp: "door",
    publicKey: credential.publicKey,
    signCount: credential.counter,
    wrappedKey,
  });
  if (added === "taken") return "refused";
  // Kept either way: when the API does not hear it, the member's tickets still ask for the step-up, which is safe.
  await ports.tellPasskeys(row, true);
  return "added";
}

/** The row's member's PRF salt for their unset.sh passkey, while the browser holds its registration challenge. */
export async function webSalt(
  ports: Pick<PasskeyPorts, "passkeys" | "random">,
  row: BrowserRow,
): Promise<Uint8Array | null> {
  if (!(await ports.passkeys.held(row))) return null;
  return ports.passkeys.salt(row.localpart, ports.random(32));
}

/**
 * Keeps the row's member's unset.sh passkey as a way to unlock, with the recovery key the page wrapped under its PRF
 * output: the assertion must answer the challenge this browser's sign-in drew, which it uses up, and the API must find
 * it the member's. Linked again after a new key, its old wrapped key is replaced.
 */
export async function linkWebPasskey(
  ports: PasskeyPorts,
  row: BrowserRow,
  assertion: AuthenticationResponseJSON,
  wrappedKey: Uint8Array,
): Promise<RegisterOutcome> {
  const challenge = await ports.passkeys.take(row);
  if (challenge === null) return "expired";
  const checked = await ports.checkWeb(row, b64url(challenge), assertion);
  if (checked === null || checked !== assertion.id) return "refused";
  const passkey: StoredPasskey = {
    credentialId: checked,
    localpart: row.localpart,
    rp: "web",
    publicKey: null,
    signCount: 0,
    wrappedKey,
  };
  if ((await ports.passkeys.add(passkey)) === "taken") {
    const existing = await ports.passkeys.find(checked);
    if (existing?.localpart !== row.localpart || existing.rp !== "web") return "refused";
    await ports.passkeys.forgetOne(row.localpart, checked);
    if ((await ports.passkeys.add(passkey)) === "taken") return "refused";
  }
  await ports.tellPasskeys(row, true);
  return "added";
}

/**
 * Forgets every passkey of the row's member, after a new recovery key made their wrapped keys stale. Only a browser
 * that just passed a sign-in gate may: one still holding its 15-minute registration challenge, not an
 * old row's cookie. The API hears "none" first: if it cannot, nothing is deleted, and a stale wrapped key only fails
 * to unlock.
 */
export async function forgetPasskeys(
  ports: Pick<PasskeyPorts, "passkeys" | "tellPasskeys">,
  row: BrowserRow,
): Promise<"forgotten" | "expired" | "unavailable"> {
  if (!(await ports.passkeys.held(row))) return "expired";
  if (!(await ports.tellPasskeys(row, false))) return "unavailable";
  await ports.passkeys.forget(row.localpart);
  return "forgotten";
}
