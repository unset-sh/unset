// A short name for a signed-in browser, such as "Firefox on Linux", from its sign-in User-Agent, so the member can tell
// browsers apart; nothing is decided by it. Tokens follow MDN's "User-Agent" header page. Order matters: Edge and Opera
// also say Chrome, Chrome also says Safari, and Android also says Linux.
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(e|A|iOS)?\//, "Edge"],
  [/\b(OPR|Opera)\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\b(Firefox|FxiOS)\//, "Firefox"],
  [/\b(Chrome|CriOS|Chromium)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\biPhone\b/, "iPhone"],
  [/\biPad\b/, "iPad"],
  [/\bAndroid\b/, "Android"],
  [/\bWindows\b/, "Windows"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bMacintosh\b/, "macOS"],
  [/\bLinux\b/, "Linux"],
];

const first = (table: typeof BROWSERS, text: string) => table.find(([pattern]) => pattern.test(text))?.[1];

/** "Browser on system", either part alone when only one is known, or "Unknown browser". */
export function deviceLabel(userAgent: string | undefined): string {
  const browser = userAgent === undefined ? undefined : first(BROWSERS, userAgent);
  const system = userAgent === undefined ? undefined : first(SYSTEMS, userAgent);
  if (browser !== undefined && system !== undefined) return `${browser} on ${system}`;
  return browser ?? (system === undefined ? "Unknown browser" : `A browser on ${system}`);
}

/** A session's kept browser name, or the name of the whole User-Agent a session made before names were kept held. */
export const storedDevice = (kept: string | null | undefined): string =>
  kept === null || kept === undefined || kept === ""
    ? deviceLabel(undefined)
    : kept.includes("/")
      ? deviceLabel(kept)
      : kept;
