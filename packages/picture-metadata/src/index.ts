// Strips a picture's metadata (GPS position, date, device, authors, thumbnails) losslessly, keeping the colour profile
// and orientation. Pure TypeScript over a Uint8Array, so web and phone clients strip the same way before upload.
// The image worker still re-encodes every upload without metadata. Format notes are in docs/formats.md.
import { isAvif, stripAvif } from "./avif.ts";
import { Animated, Malformed } from "./bytes.ts";
import { isJpeg, stripJpeg } from "./jpeg.ts";
import { isPng, stripPng } from "./png.ts";
import { isWebp, stripWebp } from "./webp.ts";

/** The formats the image worker converts (apps/image-worker src/convert.ts). */
export type PictureType = "image/jpeg" | "image/png" | "image/webp" | "image/avif";

/**
 * `unsupported`: not JPEG, PNG, WebP or AVIF. `animated`: a moving one, which the image worker refuses too.
 * `unreadable`: one of them, but its structure does not parse, so it is not sent at all rather than sent with its
 * metadata.
 */
export type Stripped =
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer>; readonly type: PictureType }
  | { readonly ok: false; readonly reason: "unsupported" | "animated" | "unreadable" };

const FORMATS = [
  { type: "image/jpeg", is: isJpeg, strip: stripJpeg },
  { type: "image/png", is: isPng, strip: stripPng },
  { type: "image/webp", is: isWebp, strip: stripWebp },
  { type: "image/avif", is: isAvif, strip: stripAvif },
] as const;

/** `picture` without its metadata, in a new array; the format is read from the bytes, never from a name or type. */
export function stripMetadata(picture: Uint8Array): Stripped {
  const format = FORMATS.find((candidate) => candidate.is(picture));
  if (format === undefined) return { ok: false, reason: "unsupported" };
  return outcome(format.type, () => format.strip(picture));
}

/**
 * A WebP somebody else made, to be shown as it is and never converted: as `stripMetadata`, and without its colour
 * profile, which can carry any bytes and is read by the browser. A picture in sRGB, as most are, looks the same.
 */
export function stripFoundWebp(picture: Uint8Array): Stripped {
  if (!isWebp(picture)) return { ok: false, reason: "unsupported" };
  return outcome("image/webp", () => stripWebp(picture, false));
}

function outcome(type: PictureType, strip: () => Uint8Array<ArrayBuffer>): Stripped {
  try {
    return { ok: true, bytes: strip(), type };
  } catch (cause) {
    if (cause instanceof Malformed) return { ok: false, reason: "unreadable" };
    if (cause instanceof Animated) return { ok: false, reason: "animated" };
    throw cause;
  }
}
