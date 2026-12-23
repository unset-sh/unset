// How the consent page (routes/connect) words an agent's request.

/** What each scope lets an agent do, as one plain sentence. */
const SCOPE_SENTENCES: Readonly<Record<string, string>> = {
  "profile.read": "See your page as the public sees it.",
  offline_access: "Keep this access without asking you again.",
};

export const scopeSentence = (scope: string): string => SCOPE_SENTENCES[scope] ?? `Use “${scope}”.`;

/** The host an agent's address names, or null when it names none a person can check. */
export function hostOf(address: string | undefined): string | null {
  if (address === undefined || !URL.canParse(address)) return null;
  const url = new URL(address);
  return url.protocol === "https:" || url.protocol === "http:" ? url.host : null;
}

const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);
/** A native app's own scheme (RFC 8252 §7.1), such as `com.example.app:` or `vscode:`. */
const APP_SCHEME = /^[a-z][a-z0-9+.-]*:$/;
/** Schemes the browser itself acts on, or that open another app with arbitrary data (Android's `intent:`). */
const BROWSER_SCHEMES = new Set([
  "about:",
  "blob:",
  "data:",
  "file:",
  "filesystem:",
  "ftp:",
  "intent:",
  "javascript:",
  "vbscript:",
  "view-source:",
  "ws:",
  "wss:",
]);

/** Schemes an operating system opens in its own parts or in Office, with what the address says. Not every one there is. */
const SYSTEM_SCHEME = /^(?:ms-.*|search|search-ms|ldap|smb):$/;

/** `address` when the browser may be sent there to return to the agent (https, http on this device only, or an app's own scheme), else null. */
export function returnAddress(address: string): string | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.username !== "" || url.password !== "") return null;
  const allowed =
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK.has(url.hostname)) ||
    (url.protocol !== "http:" &&
      APP_SCHEME.test(url.protocol) &&
      !BROWSER_SCHEMES.has(url.protocol) &&
      !SYSTEM_SCHEME.test(url.protocol));
  return allowed ? url.href : null;
}

/** Who the page says the browser goes back to: a host, or an app's scheme. */
export const returnPlace = (address: string): string | null =>
  returnAddress(address) === null ? null : (hostOf(address) ?? new URL(address).protocol.slice(0, -1));
