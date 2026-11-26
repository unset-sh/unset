// The browser's cookies for signing in, the session, the theme and adding a passkey, adapted from the old app (Undefined6799/unset at 60228f5,
// interfaces/web/src/lib/server/session.ts and sign-in-state.ts). Each is host-only by its `__Host-` prefix (Secure,
// Path=/, no Domain; RFC 6265bis §4.1.3.2) and HttpOnly. They are written through SvelteKit's `cookies` API (kit 3.2.0
// src/runtime/server/cookie.js) and read from the raw header, because `cookies.get` silently takes the first of two.
import { randomBytes } from "node:crypto";
import type { Cookies } from "@sveltejs/kit";

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/**
 * Backend's session token: Better Auth's 32-character token, a dot, and its HMAC-SHA-256 in standard base64 (better-call
 * 1.4.5 dist/crypto.mjs `makeSignature`). Backend accepts no other form (its bearer plugin requires the signature).
 */
export const SESSION_TOKEN = /^[A-Za-z0-9]{32}\.[A-Za-z0-9+/]{43}=$/;

/** What binds a sign-in to this browser: 32 random bytes, base64url, as backend's sign-in routes take it. */
export const NONCE = /^[A-Za-z0-9_-]{43}$/;

const COOKIES = {
  /**
   * The member's session token, as backend issued it at the callback. Lax, so following a link here from another
   * site arrives signed in. Set at sign-in for backend's session length (7 days, its SESSION_EXPIRES_IN_S); after
   * that the gate moves its end to the session's own on each use (session.ts), so it ends when the session does.
   */
  session: { name: "__Host-sid", sameSite: "lax", maxAge: 604_800, shape: SESSION_TOKEN },
  /** The sign-in's nonce. Lax, so the authorization server's redirect back (a top-level GET from another site) has it. */
  nonce: { name: "__Host-oauth_nonce", sameSite: "lax", maxAge: 600, shape: BASE64URL },
  /** The authorization URL waiting for /login/continue: Strict, because only our own 303 leads there. */
  target: { name: "__Host-login_target", sameSite: "strict", maxAge: 120, shape: BASE64URL },
  /** The member's theme (Settings › Appearance), for a year. Only these three values count; any other is no choice. */
  theme: { name: "__Host-theme", sameSite: "lax", maxAge: 31_536_000, shape: /^(?:dark|light|system)$/ },
  /**
   * The passkey registration this browser started (Settings › Security): backend's `ceremony`, Better Auth's signed
   * challenge id, which binds the authenticator's answer to the start. Strict, as only this site's own pages post it;
   * five minutes, the plugin's own limit for the challenge (@better-auth/passkey 1.7.25 `MAX_AGE_IN_SECONDS`).
   */
  passkey: { name: "__Host-passkey", sameSite: "strict", maxAge: 300, shape: /^[A-Za-z0-9._~%+/=-]{1,512}$/ },
} as const;

export type BrowserCookie = keyof typeof COOKIES;

const attributes = (cookie: BrowserCookie) =>
  ({ path: "/", secure: true, httpOnly: true, sameSite: COOKIES[cookie].sameSite }) as const;

/**
 * Sets `cookie` to `value`, which must have the cookie's shape, for its Max-Age, or until `expires` when given (no
 * later than the Max-Age from now). SvelteKit URI-encodes the value on the way out (its default `encode`), so a session
 * token's `+`, `/` and `=` travel as `%2B`, `%2F` and `%3D`.
 */
export function putCookie(cookies: Cookies, cookie: BrowserCookie, value: string, expires?: Date): void {
  if (!COOKIES[cookie].shape.test(value)) throw new RangeError(`${COOKIES[cookie].name}: value has the wrong shape`);
  const longest = COOKIES[cookie].maxAge;
  const seconds = expires === undefined ? longest : Math.floor((expires.getTime() - Date.now()) / 1000);
  if (!Number.isFinite(seconds)) throw new RangeError(`${COOKIES[cookie].name}: expiry is not a date`);
  cookies.set(COOKIES[cookie].name, value, { ...attributes(cookie), maxAge: Math.max(0, Math.min(seconds, longest)) });
}

/** Removes `cookie` (Max-Age=0, same attributes). */
export function dropCookie(cookies: Cookies, cookie: BrowserCookie): void {
  cookies.delete(COOKIES[cookie].name, attributes(cookie));
}

/**
 * The value of `cookie`, URI-decoded, when exactly one is sent and it has the cookie's shape, else null: two mean a
 * confused or planted jar, and neither counts.
 */
export function cookieValue(header: string | null, cookie: BrowserCookie): string | null {
  const name = COOKIES[cookie].name;
  const values = (header ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(`${name}=`))
    .map((pair) => pair.slice(name.length + 1));
  const [raw] = values;
  if (values.length !== 1 || raw === undefined) return null;
  const value = decoded(raw);
  return value !== null && COOKIES[cookie].shape.test(value) ? value : null;
}

function decoded(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** A new sign-in nonce. */
export const newNonce = (): string => randomBytes(32).toString("base64url");

export const encodeTarget = (target: string): string => Buffer.from(target).toString("base64url");
export const decodeTarget = (encoded: string): string => Buffer.from(encoded, "base64url").toString("utf8");

/**
 * `text` as a link this site may send a browser to, or null: https, or plain http when `allowHttp` (a dev stack, whose
 * PDS may have no TLS), with no user or password in it.
 */
export function safeTarget(text: string, allowHttp: boolean): string | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  const https = url.protocol === "https:" || (allowHttp && url.protocol === "http:");
  return https && url.username === "" && url.password === "" ? url.href : null;
}
