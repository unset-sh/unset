// The browser's cookies for signing in, the session, preferences and the way back. Each is host-only (`__Host-`),
// HttpOnly and set through SvelteKit's `cookies`; reads use the raw header because `cookies.get` takes the first of two.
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
   * The member's session token from the callback. Lax, so a link from another site arrives signed in. Set once, at the
   * sign-in, for as long as browsers keep one (400 days, draft-ietf-httpbis-rfc6265bis-20 §5.5): backend alone ends the
   * session, and an answer that set it again could arrive late, over a newer sign-in's.
   */
  session: { name: "__Host-sid", sameSite: "lax", maxAge: 34_560_000 },
  /**
   * The browser's name for its sign-ins. Lax, so the authorization server's redirect back (a top-level GET from another
   * site) has it. A day from when it was given and never set again (sign-in.ts `giveNonce`), so that hardly any
   * sign-in, which can take ten minutes, meets its end; one that does starts again.
   */
  nonce: { name: "__Host-oauth_nonce", sameSite: "lax", maxAge: 86_400, shape: BASE64URL },
  /**
   * Anonymous identity for the sign-in rate limiter in socket mode, kept a day. Lax so the callback redirect sends it.
   * Signed by web (login-attempt.ts); not a session and never logged.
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
  /** Home's "Get started" card, hidden in this browser for a year by its "Hide this". */
  started: { name: "__Host-started", sameSite: "lax", maxAge: 31_536_000, shape: /^hidden$/ },
  /** Home's "Take a break": when it ends (#lib/focus/break.ts). Eight days, past the longest break. */
  break: { name: "__Host-break", sameSite: "lax", maxAge: 691_200, shape: /^\d{13}$/ },
  /** The passkey registration this browser started: backend's signed `ceremony`. Strict; five minutes, the plugin's own limit. */
  passkey: { name: "__Host-passkey", sameSite: "strict", maxAge: 300, shape: /^[A-Za-z0-9._~%+/=-]{1,512}$/ },
  /** The chat hop's one-time value (GET /chat/sign-in), so the callback returns there. Lax; ten minutes. */
  chat: { name: "__Host-chat_return", sameSite: "lax", maxAge: 600, shape: CHAT_STATE },
  /** The page a visitor was on when sent to sign in, so the callback returns there. Lax; ten minutes. */
  next: { name: "__Host-login_next", sameSite: "lax", maxAge: 600, shape: SITE_PATH },
  /** An agent's signed authorization query (routes/connect), too long for `next`. Lax; ten minutes. */
  agent: { name: "__Host-agent_request", sameSite: "lax", maxAge: 600, shape: /^[A-Za-z0-9_-]{1,3800}$/ },
  /**
   * The CID of the avatar this browser last chose, or `none`, so the top bar shows it before the five-minute
   * /avatars/<did> cache turns over. Not secret: the CID is in the public profile.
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

/** Sets the session cookie, for the answer of a sign-in only. */
export function putSessionCookie(cookies: Cookies, token: string): void {
  if (!isSessionToken(token)) throw new RangeError("__Host-sid: value is outside the session transport contract");
  cookies.set(COOKIES.session.name, token, { ...attributes("session"), maxAge: COOKIES.session.maxAge });
}

/** Removes `cookie` (Max-Age=0, same attributes). */
export function dropCookie(cookies: Cookies, cookie: BrowserCookie): void {
  cookies.delete(COOKIES[cookie].name, attributes(cookie));
}

/** Removes all this browser keeps of its member and of a sign-in on its way, so the next member starts with none of it. */
export function dropSignedIn(cookies: Cookies): void {
  for (const cookie of ["session", "nonce", "target", "next", "agent", "chat"] as const) dropCookie(cookies, cookie);
}

/** This browser's sign-in nonce, or null: every tab has the same, so backend knows which sign-ins are one browser's. */
export const nonceOf = (request: Request): string | null => {
  const nonce = cookieValue(request.headers.get("cookie"), "nonce");
  return nonce !== null && NONCE.test(nonce) ? nonce : null;
};

/** The value of `cookie`, URI-decoded, when exactly one is sent and it has the cookie's shape, else null. */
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

/** `text` as a link this site may send a browser to, or null: https (http when `allowHttp`), with no user or password. */
export function safeTarget(text: string, allowHttp: boolean): string | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  const https = url.protocol === "https:" || (allowHttp && url.protocol === "http:");
  return https && url.username === "" && url.password === "" ? url.href : null;
}
