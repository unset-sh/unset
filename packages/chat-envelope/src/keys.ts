// Key ids: `<role>.<first 8 hex of SHA-256 of the raw Ed25519 public key>`, computed alike by the signer and every
// reader, so a role can hold two keys while one replaces the other. A reader takes one or two public keys per role.
import { createPrivateKey, createPublicKey } from "node:crypto";

export const API_ROLE = "api";
export const ERASE_ROLE = "erase";
export const DOOR_ROLE = "door";
export const WORKER_ROLE = "plugin-worker";
export type Role = typeof API_ROLE | typeof ERASE_ROLE | typeof DOOR_ROLE | typeof WORKER_ROLE;

/** The most public keys a reader holds for one role: the current one and the next or the last. */
export const MAX_KEYS_PER_ROLE = 2;
const RAW_KEY = /^[A-Za-z0-9_-]{43}$/;

/** A signer's private key and the kid its envelopes carry. */
export type SigningKey = { readonly key: CryptoKey; readonly kid: string };

export async function kidFor(role: Role, publicKey: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", publicKey));
  return `${role}.${Buffer.from(digest.subarray(0, 4)).toString("hex")}`;
}

/** The role a kid names, or undefined for a kid of another form. */
export function roleOf(kid: string): string | undefined {
  const match = /^([a-z-]+)\.[0-9a-f]{8}$/.exec(kid);
  return match?.[1];
}

/** One role's public keys, raw base64url (one, or two while one replaces the other), by their kid. */
export async function verifyKeys(role: Role, raw: readonly string[]): Promise<Map<string, CryptoKey>> {
  if (raw.length < 1 || raw.length > MAX_KEYS_PER_ROLE || !raw.every((key) => RAW_KEY.test(key))) {
    throw new TypeError(`${role}: one or two raw Ed25519 public keys`);
  }
  const keys = new Map<string, CryptoKey>();
  for (const key of raw) {
    const bytes = Buffer.from(key, "base64url");
    keys.set(await kidFor(role, bytes), await crypto.subtle.importKey("raw", bytes, "Ed25519", false, ["verify"]));
  }
  return keys;
}

/** An Ed25519 private key, PKCS #8 PEM, for signing as `role`, with the kid of its public half. Not extractable. */
export async function signingKey(role: Role, pem: string): Promise<SigningKey> {
  const privateKey = createPrivateKey(pem);
  const publicKey = createPublicKey(privateKey).export({ format: "jwk" });
  if (privateKey.asymmetricKeyType !== "ed25519" || typeof publicKey.x !== "string") {
    throw new TypeError(`${role}: not an Ed25519 private key`);
  }
  const key = await crypto.subtle.importKey(
    "pkcs8",
    privateKey.export({ type: "pkcs8", format: "der" }),
    "Ed25519",
    false,
    ["sign"],
  );
  return { key, kid: await kidFor(role, Buffer.from(publicKey.x, "base64url")) };
}
