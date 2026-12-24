// WebP: copies the RIFF chunks that draw a still picture (VP8X, ALPH, VP8, VP8L, and ICCP unless it is told not to) and
// drops the rest; an animated file is refused. See docs/formats.md.
import { Animated, ascii, Copy, fourcc, le32, Malformed, slice, startsWith, u32 } from "./bytes.ts";
import { orientationOf, orientationTiff } from "./exif.ts";

const KEPT = new Set(["VP8X", "ALPH", "VP8 ", "VP8L"]);
/** The colour profile. */
const PROFILE = "ICCP";

/** VP8X flag bits: animation, XMP present, Exif present and a colour profile present. */
const ANIMATION_FLAG = 0x02;
const XMP_FLAG = 0x04;
const EXIF_FLAG = 0x08;
const PROFILE_FLAG = 0x20;

export function isWebp(bytes: Uint8Array): boolean {
  return startsWith(bytes, "RIFF") && startsWith(bytes, "WEBP", 8);
}

export function stripWebp(bytes: Uint8Array, keepsProfile = true): Uint8Array<ArrayBuffer> {
  const end = 8 + u32(bytes, 4, true);
  const riff = slice(bytes, 0, end);
  const out = new Copy(riff);
  out.append(ascii("RIFF\0\0\0\0WEBP"));
  let first: string | undefined;
  let orientation: number | undefined;
  let at = 12;
  while (at < end) {
    const type = fourcc(riff, at);
    const size = u32(riff, at + 4, true);
    const start = at;
    const stop = at + 8 + size;
    if (stop > end || (type === "VP8X" && size === 0)) throw new Malformed();
    // The last chunk's padding byte may be missing; it is written back below.
    at = stop + (size % 2);
    if (type === "ANIM" || type === "ANMF") throw new Animated();
    if (type === "EXIF") orientation ??= orientationOf(slice(riff, start + 8, stop));
    if (!KEPT.has(type) && !(keepsProfile && type === PROFILE)) continue;
    first ??= type;
    out.keep(start, stop);
    if (size % 2 === 1) out.byte(0);
  }
  if (first === undefined) throw new Malformed();
  if (first === "VP8X") {
    // Its flags are the first byte of its data.
    const flags = out.at(20) ?? 0;
    if (flags & ANIMATION_FLAG) throw new Animated();
    const turned = (orientation ?? 1) !== 1;
    out.replace(20, (flags & ~(XMP_FLAG | EXIF_FLAG | (keepsProfile ? 0 : PROFILE_FLAG))) | (turned ? EXIF_FLAG : 0));
    // EXIF comes after the image data, as the specification's extended file layout puts it.
    if (turned) {
      const tiff = orientationTiff(orientation ?? 1);
      out.append(ascii("EXIF"));
      out.append(le32(tiff.byteLength));
      out.append(tiff);
    }
  }
  for (const [at, byte] of le32(out.length - 8).entries()) out.replace(4 + at, byte);
  return out.done();
}
