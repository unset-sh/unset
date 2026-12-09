// PNG: copies the critical chunks and those that set how pixels look, with their CRCs, and drops text, eXIf and every
// other ancillary chunk; an animated file is refused. See docs/formats.md.
import { Animated, ascii, be32, concat, fourcc, Malformed, slice, startsWith, u32 } from "./bytes.ts";
import { orientationOf, orientationTiff } from "./exif.ts";

const SIGNATURE = "\x89PNG\r\n\x1a\n";

const KEPT = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "iCCP",
  "sBIT",
  "cICP",
  "mDCV",
  "cLLI",
  "hRWL",
]);

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** CRC-32 as PNG section 5.5 defines it (ISO 3309), for the one chunk written here. */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typed = concat([ascii(type), data]);
  return concat([be32(data.byteLength), typed, be32(crc32(typed))]);
}

export function isPng(bytes: Uint8Array): boolean {
  return startsWith(bytes, SIGNATURE);
}

export function stripPng(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const kept: Uint8Array[] = [];
  let orientation: number | undefined;
  let firstData = -1;
  let at = SIGNATURE.length;
  if (fourcc(bytes, at + 4) !== "IHDR") throw new Malformed();
  for (;;) {
    const length = u32(bytes, at);
    const type = fourcc(bytes, at + 4);
    const whole = slice(bytes, at, at + 12 + length);
    at += 12 + length;
    if (type === "acTL") throw new Animated();
    if (type === "eXIf") orientation ??= orientationOf(whole.subarray(8, 8 + length));
    if (!KEPT.has(type)) continue;
    if (type === "IDAT" && firstData === -1) firstData = kept.length;
    kept.push(whole);
    if (type === "IEND") break;
  }
  if (firstData === -1) throw new Malformed();
  // eXIf goes before IDAT (the specification's chunk ordering table).
  if (orientation !== undefined && orientation !== 1)
    kept.splice(firstData, 0, chunk("eXIf", orientationTiff(orientation)));
  return concat([ascii(SIGNATURE), ...kept]);
}
