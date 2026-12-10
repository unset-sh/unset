// Sealing to a public key: the process that seals cannot open what it sealed. Each value gets a fresh X25519 key
// pair; HKDF-SHA256 over the shared secret gives the AES-256-GCM key, and the context is bound in as additional data.
// Only the holder of the recipient's private key, kept offline, opens it.
import {
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { checkContext, type SealContext } from "./context.ts";
import { SealError } from "./error.ts";
import { b64, decrypt, encrypt, IV_BYTES, KEY_BYTES, TAG_BYTES, unb64 } from "./seal.ts";

const LABEL = "unset.seal.box.v1|";
/** The most plaintext one box holds: a library picture with room for its record. */
export const MAX_BOX_PLAINTEXT = 4 * 1024 * 1024;
const X25519_SPKI = Buffer.from("302a300506032b656e032100", "hex");
const X25519_PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");

/** A raw 32-byte X25519 public key, unpadded base64url, as config holds it. */
export function boxPublicKey(raw: string): KeyObject {
  return createPublicKey({ key: Buffer.concat([X25519_SPKI, unb64(raw, KEY_BYTES)]), format: "der", type: "spki" });
}

/** A raw 32-byte X25519 private key, unpadded base64url: only the offline opener ever loads one. */
export function boxPrivateKey(raw: string): KeyObject {
  return createPrivateKey({ key: Buffer.concat([X25519_PKCS8, unb64(raw, KEY_BYTES)]), format: "der", type: "pkcs8" });
}

const rawOf = (key: KeyObject): Buffer => Buffer.from(key.export({ format: "der", type: "spki" })).subarray(12);

function keyFor(shared: Buffer, ephemeral: Buffer, recipient: Buffer, context: SealContext): Buffer {
  return Buffer.from(hkdfSync("sha256", shared, Buffer.concat([ephemeral, recipient]), LABEL + context, KEY_BYTES));
}

/** `b1.<ephemeral public key>.<iv>.<ciphertext+tag>` for `recipient`; `ephemeral` and `iv` are fixed only in known-answer tests. */
export function sealTo(
  recipient: KeyObject,
  plaintext: Uint8Array,
  context: SealContext,
  ephemeral: KeyObject = generateKeyPairSync("x25519").privateKey,
  iv: Buffer = randomBytes(IV_BYTES),
): string {
  checkContext(context);
  if (plaintext.length > MAX_BOX_PLAINTEXT) throw new SealError("seal.too_large");
  const ephemeralPublic = rawOf(createPublicKey(ephemeral));
  const key = keyFor(
    diffieHellman({ privateKey: ephemeral, publicKey: recipient }),
    ephemeralPublic,
    rawOf(recipient),
    context,
  );
  return `b1.${b64(ephemeralPublic)}.${b64(iv)}.${b64(encrypt(key, iv, plaintext, LABEL + context))}`;
}

/** The plaintext of a box sealed to the public half of `recipient` for `context`. */
export function openSealed(recipient: KeyObject, sealed: string, context: SealContext): Uint8Array {
  checkContext(context);
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== "b1") throw new SealError("seal.format");
  const [, ephemeralText, ivText, data] = parts as [string, string, string, string];
  const ephemeralPublic = unb64(ephemeralText, KEY_BYTES);
  const ciphertext = unb64(data, null);
  if (ciphertext.length > MAX_BOX_PLAINTEXT + TAG_BYTES) throw new SealError("seal.too_large");
  let shared: Buffer;
  try {
    shared = diffieHellman({ privateKey: recipient, publicKey: boxPublicKey(ephemeralText) });
  } catch {
    throw new SealError("seal.auth_failed");
  }
  const key = keyFor(shared, ephemeralPublic, rawOf(createPublicKey(recipient)), context);
  return decrypt(key, unb64(ivText, IV_BYTES), ciphertext, LABEL + context);
}
