// The sign-in rate-limit cookie (hooks.server.ts, socket mode). Web mints the value and checks it on the way back.
// A client-supplied string is not a key: without the signature it shares the one bucket for callers who have no
// cookie. When every copy of web shares a rate-limit store, they also share RATE_LIMIT_KEY, and that key signs the
// cookie so a browser is the same client on every copy. One process, with no store, signs with a key it keeps in
// memory; a restart retires those cookies into the shared bucket until the next allowed sign-in sets a new one.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const ID_BYTES = 32;
/** base64url of 32 bytes, with no padding. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** `id.mac`, each 32 bytes, base64url. */
export const LOGIN_ATTEMPT = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;

const localKey = randomBytes(ID_BYTES);

/** The signing key: the shared rate-limit key when web is scaled, otherwise this process's own. */
export function loginAttemptSigningKey(configured: Uint8Array | undefined): Uint8Array {
  return configured === undefined || configured.byteLength < ID_BYTES ? localKey : configured;
}

function mac(key: Uint8Array, id: string): Buffer {
  return createHmac("sha256", key).update(`unset.web.login-attempt:${id}`).digest();
}

/** A new cookie value. The id is the rate-limit key; the mac is how the next request knows web minted it. */
export function mintLoginAttempt(key: Uint8Array): string {
  const id = randomBytes(ID_BYTES).toString("base64url");
  return `${id}.${mac(key, id).toString("base64url")}`;
}

/**
 * The id inside a cookie value web signed with `key`, or null. A missing, repeated, malformed or forged value is
 * null, so the limiter treats that request as a client with no key.
 */
export function verifiedLoginAttempt(value: string | null, key: Uint8Array): string | null {
  if (value === null || !LOGIN_ATTEMPT.test(value)) return null;
  const dot = value.indexOf(".");
  const id = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (!TOKEN.test(id) || !TOKEN.test(sig)) return null;
  const expected = mac(key, id);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  return id;
}
