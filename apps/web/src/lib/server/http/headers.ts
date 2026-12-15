// The security headers every web response carries besides its CSP and HSTS (server.ts builds HSTS from config with
// server-kit's hstsHeader). The web process
// sets them on every response, error pages and build files included (server.ts); the CSP itself is
// csp.ts beside this file.

export type HeaderSet = Readonly<Record<string, string>>;

const PERMISSIONS =
  "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), browsing-topics=()";

export const SECURITY_HEADERS: HeaderSet = Object.freeze({
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "x-frame-options": "DENY",
  "permissions-policy": PERMISSIONS,
});
