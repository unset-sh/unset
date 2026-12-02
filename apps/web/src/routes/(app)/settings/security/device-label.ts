// A short name for a signed-in browser, such as "Firefox on Linux", from the User-Agent it sent at sign-in. Only for
// the member to tell their browsers apart: a User-Agent is the browser's own claim, so nothing is decided by it.
// The tokens are the ones each browser documents for its User-Agent (MDN "User-Agent" header, "Browser name and
// version" and "Platform", https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/User-Agent). Order
// matters: Edge and Opera also say Chrome, Chrome also says Safari, and Android also says Linux.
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
