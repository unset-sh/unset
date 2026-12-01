// WebP: the RIFF chunks that draw the picture, copied byte for byte, and nothing else. The WebP container
// specification (RFC 9649; libwebp doc/webp-container-spec.txt, read 2026-12-01) gives the layout: "RIFF", the file size after these 8 bytes (little-endian), "WEBP", then
// chunks of a FourCC, a little-endian size and the data, padded to an even length. A simple file (VP8 or VP8L alone)
// carries no metadata; an extended one starts with VP8X, whose flags say whether ICCP, ALPH, EXIF, XMP or ANIM follow.
//
// Kept: the chunks the specification names as "necessary for reconstruction and color correction", in their order:
// VP8X, ICCP, ANIM and ANMF (so a moving picture is still refused as one), ALPH, VP8, VP8L. Dropped:
// EXIF, XMP and unknown chunks, and anything past the RIFF size. Orientation goes back as an EXIF chunk of its own.
import { ascii, concat, fourcc, le32, Malformed, slice, startsWith, u32 } from "./bytes.ts";
import { orientationOf, orientationTiff } from "./exif.ts";

const KEPT = new Set(["VP8X", "ICCP", "ANIM", "ANMF", "ALPH", "VP8 ", "VP8L"]);

/** VP8X flag bits (RFC 9649 2.7): XMP present and Exif present. */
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
  const kept: Uint8Array[] = [];
  let orientation = 1;
  let at = 12;
  while (at < end) {
    const type = fourcc(riff, at);
    const size = u32(riff, at + 4, true);
    const padded = size + (size % 2);
    // The last chunk's padding byte may be missing; anything else that runs past the RIFF size is broken.
    const whole = at + 8 + padded <= end ? slice(riff, at, at + 8 + padded) : slice(riff, at, at + 8 + size);
    at += 8 + padded;
    if (type === "EXIF" && orientation === 1) orientation = orientationOf(whole.subarray(8, 8 + size));
    if (KEPT.has(type)) kept.push(whole);
  }
  const first = kept[0];
  if (first === undefined) throw new Malformed();
  if (fourcc(first, 0) === "VP8X") {
    // A copy, so the caller's bytes are left as they were.
    const header = first.slice();
    const flags = header[8] ?? 0;
    header[8] = (flags & ~(XMP_FLAG | EXIF_FLAG)) | (orientation === 1 ? 0 : EXIF_FLAG);
    kept[0] = header;
    // EXIF comes after the image data, as the specification's extended file layout puts it.
    if (orientation !== 1) kept.push(chunk("EXIF", orientationTiff(orientation)));
  }
  const body = concat([ascii("WEBP"), ...kept]);
  return concat([ascii("RIFF"), le32(body.byteLength), body]);
}
