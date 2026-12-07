// The sign-in rate-limit cookie (hooks.server.ts, socket mode). Web mints the value and checks it on the way back.
// A client-supplied string is not a key: without the signature a sign-in step is refused (hooks.server.ts). When every copy of web shares a rate-limit store, they also share RATE_LIMIT_KEY, and that key signs the
// cookie so a browser is the same client on every copy. One process, with no store, signs with a key it keeps in
// memory; a restart retires those cookies, and a browser gets a new one the next time it opens GET /login.
// The signature covers when the key was minted, and a key counts for a day from then, so keys cannot be stockpiled.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const ID_BYTES = 32;
/** How long a key counts from its minting, the cookie's own lifetime (cookies.ts). */
export const LOGIN_ATTEMPT_S = 86_400;
/** A key minted this far ahead of this process's clock still counts: copies of web may disagree by a little. */
const CLOCK_SKEW_S = 60;
/** base64url of 32 bytes, with no padding. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** `id.issued.mac`: the id and mac 32 bytes each, base64url; `issued` in Unix seconds. */
export const LOGIN_ATTEMPT = /^[A-Za-z0-9_-]{43}\.[0-9]{10}\.[A-Za-z0-9_-]{43}$/;

const localKey = randomBytes(ID_BYTES);

/** The signing key: the shared rate-limit key when web is scaled, otherwise this process's own. */
export function loginAttemptSigningKey(configured: Uint8Array | undefined): Uint8Array {
  return configured === undefined || configured.byteLength < ID_BYTES ? localKey : configured;
}

function mac(key: Uint8Array, id: string, issued: string): Buffer {
  return createHmac("sha256", key).update(`unset.web.login-attempt:${id}.${issued}`).digest();
}

const nowS = () => Math.floor(Date.now() / 1000);

/** A new cookie value. The id is the rate-limit key; the mac is how the next request knows web minted it, and when. */
export function mintLoginAttempt(key: Uint8Array, now = nowS()): string {
  const id = randomBytes(ID_BYTES).toString("base64url");
  const issued = String(now);
  return `${id}.${issued}.${mac(key, id, issued).toString("base64url")}`;
}

/**
 * The id inside a cookie value web signed with `key` within the last day, or null. A missing, repeated, malformed,
 * forged or expired value is null, so the limiter treats that request as a client with no key.
 */
export function verifiedLoginAttempt(value: string | null, key: Uint8Array, now = nowS()): string | null {
  if (value === null || !LOGIN_ATTEMPT.test(value)) return null;
  const [id = "", issued = "", sig = ""] = value.split(".");
  if (!TOKEN.test(id) || !TOKEN.test(sig)) return null;
  const expected = mac(key, id, issued);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  const age = now - Number(issued);
  return age < LOGIN_ATTEMPT_S && age >= -CLOCK_SKEW_S ? id : null;
}
