// WebP: the RIFF chunks that draw the picture, copied byte for byte, and nothing else. The WebP container
// specification (RFC 9649; libwebp doc/webp-container-spec.txt, read 2026-12-01) gives the layout: "RIFF", the file size after these 8 bytes (little-endian), "WEBP", then
// chunks of a FourCC, a little-endian size and the data, padded to an even length. A simple file (VP8 or VP8L alone)
// carries no metadata; an extended one starts with VP8X, whose flags say whether ICCP, ALPH, EXIF, XMP or ANIM follow.
//
// Kept: the chunks the specification names as "necessary for reconstruction and color correction" for a still picture,
// in their order: VP8X, ICCP, ALPH, VP8, VP8L, each padded to an even length. An animated WebP (ANIM, ANMF or the VP8X
// animation flag) is refused as a moving picture. Dropped:
// EXIF, XMP and unknown chunks, and anything past the RIFF size. Orientation goes back as an EXIF chunk of its own.
import { Animated, ascii, concat, fourcc, le32, Malformed, slice, startsWith, u32 } from "./bytes.ts";
import { orientationOf, orientationTiff } from "./exif.ts";

const KEPT = new Set(["VP8X", "ICCP", "ALPH", "VP8 ", "VP8L"]);

/** VP8X flag bits: animation, XMP present and Exif present. */
const ANIMATION_FLAG = 0x02;
const XMP_FLAG = 0x04;
const EXIF_FLAG = 0x08;

export function isWebp(bytes: Uint8Array): boolean {
  return startsWith(bytes, "RIFF") && startsWith(bytes, "WEBP", 8);
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const padding = data.byteLength % 2 === 1 ? [Uint8Array.of(0)] : [];
  return concat([ascii(type), le32(data.byteLength), data, ...padding]);
}

export function stripWebp(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const end = 8 + u32(bytes, 4, true);
  const riff = slice(bytes, 0, end);
  const kept: { type: string; data: Uint8Array }[] = [];
  let orientation: number | undefined;
  let at = 12;
  while (at < end) {
    const type = fourcc(riff, at);
    const size = u32(riff, at + 4, true);
    // The last chunk's padding byte may be missing; it is written back below.
    const data = slice(riff, at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
    if (type === "ANIM" || type === "ANMF") throw new Animated();
    if (type === "EXIF") orientation ??= orientationOf(data);
    if (KEPT.has(type)) kept.push({ type, data });
  }
  const first = kept[0];
  if (first === undefined) throw new Malformed();
  if (first.type === "VP8X") {
    const flags = first.data[0] ?? 0;
    if (flags & ANIMATION_FLAG) throw new Animated();
    // A copy, so the caller's bytes are left as they were.
    const header = first.data.slice();
    const turned = (orientation ?? 1) !== 1;
    header[0] = (flags & ~(XMP_FLAG | EXIF_FLAG)) | (turned ? EXIF_FLAG : 0);
    kept[0] = { type: "VP8X", data: header };
    // EXIF comes after the image data, as the specification's extended file layout puts it.
    if (turned) kept.push({ type: "EXIF", data: orientationTiff(orientation ?? 1) });
  }
  const body = concat([ascii("WEBP"), ...kept.map(({ type, data }) => chunk(type, data))]);
  return concat([ascii("RIFF"), le32(body.byteLength), body]);
}
