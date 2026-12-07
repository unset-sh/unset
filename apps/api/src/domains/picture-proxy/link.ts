// Links to the picture proxy (Alex, 2026-12-07): Unset rewrites a picture another site serves into a link it signs, so
// the proxy fetches only what Unset asked for and is no open relay. A link names the source, the size to serve and
// how long it lives: `kept` for a picture shown again and again (an embed's thumbnail), cached by the proxy and never
// expiring; otherwise it expires at `expires` (Unix seconds) and is never stored. The signature is HMAC-SHA256 over
// the encoded payload, with the key the API and the proxy share.
import { createHmac, timingSafeEqual } from "node:crypto";

/** Where the proxy answers, on web's own origin: the edge routes this path to it. */
export const PICTURE_PROXY_PATH = "/_picture/";

/** The longest side of each size, in pixels: a thumbnail for lists and embeds, or the whole picture. */
export const PICTURE_SIDES = { thumb: 512, full: 2560 } as const;
export type PictureSize = keyof typeof PICTURE_SIDES;

/** How long an expiring link lasts: a page of search results stays good for a day. */
export const ONCE_LINK_S = 86_400;

/** The longest source address a link carries. */
const MAX_SOURCE = 2048;
/** HMAC-SHA256's whole output, base64url. */
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;
const PAYLOAD = /^[A-Za-z0-9_-]{1,3000}$/;

export type PictureLink = {
  readonly source: string;
  readonly size: PictureSize;
} & ({ readonly kept: true } | { readonly kept: false; readonly expires: number });

const sign = (key: Uint8Array, payload: string) => createHmac("sha256", key).update(payload).digest("base64url");

/** An https address on port 443 with no credentials, as the URL parser writes it; anything else gets no link. */
function sourceOf(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_SOURCE || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return null;
  return url.href.length > MAX_SOURCE ? null : url.href;
}

/** The path of a signed link to `link`, or null for a source the proxy would never fetch. */
export function pictureLink(key: Uint8Array, link: PictureLink): string | null {
  const source = sourceOf(link.source);
  if (source === null) return null;
  const body = link.kept ? { u: source, s: link.size, k: 1 } : { u: source, s: link.size, e: link.expires };
  const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
  return `${PICTURE_PROXY_PATH}${payload}/${sign(key, payload)}`;
}

/**
 * The link a path names, when its signature is ours and it has not expired at `nowS`; null otherwise. The
 * signature is checked before the payload is parsed, so nothing anyone else wrote is ever decoded.
 */
export function readPictureLink(key: Uint8Array, path: string, nowS: number): PictureLink | null {
  if (!path.startsWith(PICTURE_PROXY_PATH)) return null;
  const [payload = "", signature = "", ...rest] = path.slice(PICTURE_PROXY_PATH.length).split("/");
  if (rest.length > 0 || !PAYLOAD.test(payload) || !SIGNATURE.test(signature)) return null;
  const expected = Buffer.from(sign(key, payload));
  if (!timingSafeEqual(expected, Buffer.from(signature))) return null;
  const body = JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
  const source = sourceOf(body.u);
  const size = body.s;
  if (source === null || (size !== "thumb" && size !== "full")) return null;
  if (body.k === 1) return { source, size, kept: true };
  const expires = body.e;
  if (typeof expires !== "number" || !Number.isInteger(expires) || expires <= nowS) return null;
  return { source, size, kept: false, expires };
}
