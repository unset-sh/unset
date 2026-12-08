// Fetches the picture behind a signed proxy link (domains/picture-proxy) through the egress guard's picture-source
// policy: https on port 443 to public addresses only, each checked after DNS and again at every redirect, at most
// REDIRECTS of them, under one deadline and a byte cap, and answered only with a picture media type. Which picture it
// is, and whether it is one, is the image worker's call.
import type { SourceRead } from "../../domains/picture-proxy/proxy.ts";
import { type NetGuard, NetGuardError, pictureSource } from "../egress/index.ts";

const REDIRECTS = 3;
const PICTURE_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/avif"];
/** Failures of the network or the source's server, not of what it sent: worth trying again later. */
const UNAVAILABLE = new Set([
  "egress.dns_failed",
  "egress.dns_timeout",
  "egress.connect",
  "egress.tls",
  "egress.timeout",
]);

export function createPictureSource(options: {
  readonly guard: NetGuard;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}): SourceRead {
  return async (url) => {
    try {
      const response = await options.guard.request(pictureSource, {
        url,
        headers: { accept: PICTURE_TYPES.join(", ") },
        accept: PICTURE_TYPES,
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxBytes,
        redirects: REDIRECTS,
      });
      if (response.status === 200 && response.body.byteLength > 0) return { ok: true, bytes: response.body };
      return { ok: false, code: response.status >= 500 ? "unavailable" : "refused" };
    } catch (error) {
      if (!(error instanceof NetGuardError)) throw error;
      return { ok: false, code: UNAVAILABLE.has(error.code) ? "unavailable" : "refused" };
    }
  };
}
