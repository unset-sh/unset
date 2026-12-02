// A picture's bytes without what it says about the person who took it: the camera's GPS position, the date, the
// device, the software, authors and comments, thumbnails and maker notes. Lossless: the image data is copied byte for
// byte, so stripping changes no pixel. Kept: what is needed to draw it right, the colour profile and the orientation.
// Pure TypeScript over a Uint8Array, with no DOM, so the web app and a phone app strip the same way before a picture
// leaves the device. The image worker (apps/image-worker) still re-encodes every upload without metadata, so a client
// that skips this step leaks nothing further than the upload itself.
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
  try {
    return { ok: true, bytes: format.strip(picture), type: format.type };
  } catch (cause) {
    if (cause instanceof Malformed) return { ok: false, reason: "unreadable" };
    if (cause instanceof Animated) return { ok: false, reason: "animated" };
    throw cause;
  }
}
