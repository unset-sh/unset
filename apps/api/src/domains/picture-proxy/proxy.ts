// The picture proxy's one operation: a signed link in, a WebP out. The source is fetched through the egress guard
// (public addresses only, checked again after DNS and at each redirect, capped in size and time), and the bytes are
// decoded and re-encoded by the image worker, which reads only JPEG, PNG, WebP and AVIF and writes a WebP with no
// metadata, so what reaches a browser is always a real picture we made. A kept link's picture is stored in the cache
// by its source and size; an expiring link's never is.
import { createHash } from "node:crypto";
import type { ImageConverter } from "../image/upload.ts";
import { PICTURE_SIDES, type PictureSize, readPictureLink } from "./link.ts";

/** `refused`: the source is not a public https address, or it answered with no picture. */
export type SourceRead = (
  url: string,
) => Promise<
  { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly code: "refused" | "unavailable" }
>;

/** Kept pictures by key. A cache that cannot answer is a miss; one that cannot store is skipped. */
export type PictureCache = {
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, webp: Uint8Array): Promise<void>;
};

export type ProxyAnswer =
  | { readonly ok: true; readonly webp: Uint8Array; readonly kept: boolean }
  /** `not_found`: no link of ours. `refused`: the source has no picture we serve. `busy`: try again shortly. */
  | { readonly ok: false; readonly code: "not_found" | "refused" | "busy" | "unavailable" };

const cacheKey = (source: string, size: PictureSize) => createHash("sha256").update(`${size}\n${source}`).digest("hex");

export function createPictureProxy(deps: {
  readonly key: Uint8Array;
  readonly read: SourceRead;
  readonly convert: ImageConverter;
  readonly cache?: PictureCache;
  readonly nowS: () => number;
  /** Pictures fetched at once; past it the next answers busy. */
  readonly maxInFlight: number;
}) {
  let inFlight = 0;
  return async (path: string): Promise<ProxyAnswer> => {
    const link = readPictureLink(deps.key, path, deps.nowS());
    if (link === null) return { ok: false, code: "not_found" };
    const key = cacheKey(link.source, link.size);
    if (link.kept && deps.cache) {
      const hit = await deps.cache.get(key).catch(() => null);
      if (hit !== null) return { ok: true, webp: hit, kept: true };
    }
    if (inFlight >= deps.maxInFlight) return { ok: false, code: "busy" };
    inFlight += 1;
    try {
      const read = await deps.read(link.source);
      if (!read.ok) return read;
      const converted = await deps.convert(read.bytes, PICTURE_SIDES[link.size]);
      if (!converted.ok) {
        const { code } = converted;
        return { ok: false, code: code === "busy" || code === "unavailable" ? code : "refused" };
      }
      if (link.kept && deps.cache) await deps.cache.put(key, converted.image.webp).catch(() => undefined);
      return { ok: true, webp: converted.image.webp, kept: link.kept };
    } finally {
      inFlight -= 1;
    }
  };
}
