// The browser's cookies for signing in, the session, the theme, home's hidden reminder, adding a passkey and the way
// back to chat.
// Each is host-only by its `__Host-` prefix (Secure,
// Path=/, no Domain; RFC 6265bis §4.1.3.2) and HttpOnly. They are written through SvelteKit's `cookies` API (kit 3.2.0
// src/runtime/server/cookie.js) and read from the raw header, because `cookies.get` silently takes the first of two.
import { randomBytes } from "node:crypto";
import type { Cookies } from "@sveltejs/kit";
import { isSessionToken } from "../accounts/index.ts";
import { LOGIN_ATTEMPT, LOGIN_ATTEMPT_S } from "./login-attempt.ts";

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** What binds a sign-in to this browser: 32 random bytes, base64url, as backend's sign-in routes take it. */
export const NONCE = /^[A-Za-z0-9_-]{43}$/;

/** The chat door's one-time value for its sign-in hop (apps/chat-door): 32 random bytes, base64url. */
export const CHAT_STATE = /^[A-Za-z0-9_-]{43}$/;

/** A path on this site, never another origin's: one slash, then no second slash or backslash. */
export const SITE_PATH = /^\/(?![/\\])[\x21-\x7e]{0,511}$/;

const COOKIES = {
  /**
   * The member's session token, as backend issued it at the callback. Lax, so following a link here from another
   * site arrives signed in. Its expiry always comes from the API: first at the callback, then on each session read.
   */
  session: { name: "__Host-sid", sameSite: "lax" },
  /** The sign-in's nonce. Lax, so the authorization server's redirect back (a top-level GET from another site) has it. */
  nonce: { name: "__Host-oauth_nonce", sameSite: "lax", maxAge: 600, shape: BASE64URL },
  /**
   * Anonymous sign-in identity for the rate limiter in socket mode. Lax, so the callback redirect still sends it.
   * A day, so a browser that has started once is not thrown back onto the shared bucket every few minutes. Web mints
   * it and checks the signature and its signed minting time (login-attempt.ts); it is not a session and it is never
   * logged.
   */
  attempt: { name: "__Host-login_attempt", sameSite: "lax", maxAge: LOGIN_ATTEMPT_S, shape: LOGIN_ATTEMPT },
  /** The authorization URL waiting for /login/continue: Strict, because only our own 303 leads there. */
  target: { name: "__Host-login_target", sameSite: "strict", maxAge: 120, shape: BASE64URL },
  /** The member's theme (Settings › Appearance), for a year. Only these three values count; any other is no choice. */
  theme: { name: "__Host-theme", sameSite: "lax", maxAge: 31_536_000, shape: /^(?:dark|light|system)$/ },
  /** The member's accessibility choices (Settings › Accessibility, #lib/accessibility.ts), for a year: up to five words. */
  access: {
    name: "__Host-access",
    sameSite: "lax",
    maxAge: 31_536_000,
    shape: /^[a-z-]{1,20}(?:\.[a-z-]{1,20}){0,4}$/,
  },
  /** Home's passkey reminder, hidden in this browser for a year by its "Don't remind me" (routes/(app)/home). */
  quiet: { name: "__Host-quiet", sameSite: "lax", maxAge: 31_536_000, shape: /^passkey$/ },
  /**
   * The passkey registration this browser started (Settings › Security): backend's `ceremony`, Better Auth's signed
   * challenge id, which binds the authenticator's answer to the start. Strict, as only this site's own pages post it;
   * five minutes, the plugin's own limit for the challenge (@better-auth/passkey 1.7.25 `MAX_AGE_IN_SECONDS`).
   */
  passkey: { name: "__Host-passkey", sameSite: "strict", maxAge: 300, shape: /^[A-Za-z0-9._~%+/=-]{1,512}$/ },
  /**
   * The chat hop a visitor was on when sent to sign in (GET /chat/sign-in): the door's one-time value, so the callback
   * goes back there. Lax, so the authorization server's redirect back has it; the door's own value lives 600 s too.
   */
  chat: { name: "__Host-chat_return", sameSite: "lax", maxAge: 600, shape: CHAT_STATE },
  /**
   * The page a visitor was on when sent to sign in, so the callback sends them back to it. Lax, as the callback is a
   * redirect from the authorization server; ten minutes, like the sign-in's nonce.
   */
  next: { name: "__Host-login_next", sameSite: "lax", maxAge: 600, shape: SITE_PATH },
  /**
   * An agent's request a visitor was asked to sign in for (routes/connect): the authorization server's signed query,
   * base64url, too long for `next`. Lax, so it survives the sign-in's redirects; ten minutes, like `next`.
   */
  agent: { name: "__Host-agent_request", sameSite: "lax", maxAge: 600, shape: /^[A-Za-z0-9_-]{1,3800}$/ },
  /**
   * The avatar this browser last chose (/me/avatar): its picture's CID, or `none` for the generated one, so the top bar
   * draws it at once rather than the old one /avatars/<did> keeps for five minutes. Ten minutes outlasts that cache;
   * a change made on another device shows here once the cache runs out. Not secret: the CID is in the public profile.
   */
  avatar: { name: "__Host-avatar", sameSite: "lax", maxAge: 600, shape: /^(?:none|b[a-z2-7]{7,255})$/ },
} as const;

export type BrowserCookie = keyof typeof COOKIES;

const attributes = (cookie: BrowserCookie) =>
  ({ path: "/", secure: true, httpOnly: true, sameSite: COOKIES[cookie].sameSite }) as const;

/** Sets a non-session cookie for its own lifetime, using SvelteKit's native serialization. */
export function putCookie(cookies: Cookies, cookie: Exclude<BrowserCookie, "session">, value: string): void {
  if (!COOKIES[cookie].shape.test(value)) throw new RangeError(`${COOKIES[cookie].name}: value has the wrong shape`);
  cookies.set(COOKIES[cookie].name, value, { ...attributes(cookie), maxAge: COOKIES[cookie].maxAge });
}

/** The session cookie expires with the API session; there is no web lifetime default or cap.
 * SvelteKit 3.2.0 Cookies.set passes expires through its native serializer (src/runtime/server/cookie.js). */
export function putSessionCookie(cookies: Cookies, token: string, expires: Date): void {
  if (!isSessionToken(token)) throw new RangeError("__Host-sid: value is outside the session transport contract");
  if (!Number.isFinite(expires.getTime())) throw new RangeError("__Host-sid: expiry is not a date");
  cookies.set(COOKIES.session.name, token, { ...attributes("session"), expires });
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
  return value !== null && (cookie === "session" ? isSessionToken(value) : COOKIES[cookie].shape.test(value))
    ? value
    : null;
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
