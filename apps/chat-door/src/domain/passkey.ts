// A member's unset.cc chat passkeys: the door's own WebAuthn credentials, each kept with the recovery key the browser
// wrapped under its PRF output, which the door never sees. A `door`-gated ticket is redeemed only after one of them
// verifies here. See docs/design.md.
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

/** One of a member's retired passkeys: no longer a way in, it opens the recovery keys it wrapped before a reset. */
export type RetiredPasskey = {
  readonly credentialId: string;
  readonly rp: "door" | "web";
  readonly publicKey: Uint8Array | null;
  /** The highest counter its copies hold. */
  readonly signCount: number;
  /** Its wrapped old recovery keys, newest first: one per reset it was kept through. */
  readonly wrappedKeys: readonly Uint8Array[];
};

export type Passkeys = {
  find(credentialId: string): Promise<StoredPasskey | null>;
  /** The member's passkeys, oldest first. */
  list(localpart: string): Promise<ListedPasskey[]>;
  /**
   * Deletes one passkey of the member with its wrapped key, retired copies included: how many they have left, or null
   * when it is not theirs.
   */
  forgetOne(localpart: string, credentialId: string): Promise<number | null>;
  /** Deletes the member's active copy of one passkey to keep it again, leaving its retired copies: false when none. */
  replaceable(localpart: string, credentialId: string): Promise<boolean>;
  /** "taken" when the credential id is kept already. */
  add(passkey: StoredPasskey): Promise<"added" | "taken">;
  /** Moves the counter from `from` to `to`, noting the use; false when another sign-in moved it first. */
  count(credentialId: string, from: number, to: number): Promise<boolean>;
  /** Retires every passkey of the member: one with a wrapped key moves to the retired list, the rest go. */
  forget(localpart: string): Promise<void>;
  /** The member's retired passkeys, oldest first, each once however many resets it was kept through. */
  retired(localpart: string): Promise<readonly { readonly credentialId: string; readonly rp: "door" | "web" }[]>;
  /** One retired passkey of the member, or null. */
  findRetired(localpart: string, credentialId: string): Promise<RetiredPasskey | null>;
  /** Moves every copy of a retired passkey's counter to `to`; false when a sign-in elsewhere moved it past `from`. */
  countRetired(localpart: string, credentialId: string, from: number, to: number): Promise<boolean>;
  /** Deletes the member's retired passkeys, with their message history. */
  forgetRetired(localpart: string): Promise<void>;
  /** The browser's one retired-passkey challenge, replacing any before, until `seconds` pass. */
  offerRetired(row: BrowserRow, challenge: Uint8Array, seconds: number): Promise<void>;
  /** Takes the browser's retired-passkey challenge, once, if it has not run out. */
  takeRetired(row: BrowserRow): Promise<Uint8Array | null>;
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
    if (!(await ports.passkeys.replaceable(row.localpart, checked))) return "refused";
    if ((await ports.passkeys.add(passkey)) === "taken") return "refused";
  }
  await ports.tellPasskeys(row, true);
  return "added";
}

/**
 * Retires every passkey of the row's member, after a new recovery key made their wrapped keys stale: none signs in any
 * more, and each with a wrapped key can still open the old one (openRetired). Only a browser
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

/** How long a browser may answer its retired-passkey challenge. */
export const RETIRED_S = 300;

export type RetiredOffer = {
  readonly challenge: Uint8Array;
  readonly credentials: readonly { readonly id: string; readonly rp: "door" | "web" }[];
  /** The member's PRF salt, when one of them is an unset.sh passkey. */
  readonly salt: Uint8Array | null;
};

/**
 * A challenge for the row's member's retired passkeys, and which they are: null when there is none. Drawing one never
 * counts as a sign-in: it lives apart from the registration challenge that `/passkeys/forget` asks for.
 */
export async function offerRetired(
  ports: Pick<PasskeyPorts, "passkeys" | "random">,
  row: BrowserRow,
): Promise<RetiredOffer | null> {
  const retired = await ports.passkeys.retired(row.localpart);
  if (retired.length === 0) return null;
  const challenge = ports.random(32);
  await ports.passkeys.offerRetired(row, challenge, RETIRED_S);
  const salt = retired.some((passkey) => passkey.rp === "web")
    ? await ports.passkeys.salt(row.localpart, ports.random(32))
    : null;
  return { challenge, credentials: retired.map(({ credentialId, rp }) => ({ id: credentialId, rp })), salt };
}

/**
 * The old wrapped keys of the retired passkey `assertion` names, once it answers the challenge this browser drew,
 * which it uses up: the door checks its own passkey's signature, the API an unset.sh one.
 */
export async function openRetired(
  ports: Pick<PasskeyPorts, "passkeys" | "rp" | "checkWeb">,
  row: BrowserRow,
  assertion: AuthenticationResponseJSON,
): Promise<readonly Uint8Array[] | "expired" | "refused"> {
  const challenge = await ports.passkeys.takeRetired(row);
  if (challenge === null) return "expired";
  const retired = await ports.passkeys.findRetired(row.localpart, assertion.id);
  if (retired === null) return "refused";
  if (retired.rp === "web" || retired.publicKey === null) {
    const checked = await ports.checkWeb(row, b64url(challenge), assertion);
    return checked === retired.credentialId ? retired.wrappedKeys : "refused";
  }
  let verified;
  try {
    verified = await verifyAuthenticationResponse({
      response: assertion,
      expectedChallenge: b64url(challenge),
      expectedOrigin: ports.rp.origin,
      expectedRPID: ports.rp.rpId,
      credential: {
        id: retired.credentialId,
        publicKey: new Uint8Array(retired.publicKey),
        counter: retired.signCount,
      },
      requireUserVerification: true,
    });
  } catch {
    return "refused";
  }
  if (!verified.verified) return "refused";
  const moved = await ports.passkeys.countRetired(
    row.localpart,
    retired.credentialId,
    retired.signCount,
    verified.authenticationInfo.newCounter,
  );
  return moved ? retired.wrappedKeys : "refused";
}
