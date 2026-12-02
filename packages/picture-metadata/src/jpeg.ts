// JPEG: the segments a decoder needs, copied byte for byte, and nothing else. ITU-T T.81 Annex B gives the layout:
// markers 0xFF xx, each segment but SOI, EOI, RSTn and TEM followed by a 2-byte length that counts itself, and after
// each SOS header the entropy-coded data, in which 0xFF is followed by 0x00 (a stuffed byte) or RSTn.
//
// Kept: the tables, frame and scan headers (SOFn, DHT, DAC, DQT, DRI, DNL, SOS, DHP, EXP), restart markers, the
// ICC profile (APP2 "ICC_PROFILE", so colours stay right) and Adobe's APP14 (it says how to read the colour channels).
// Dropped: every other APPn (Exif with its GPS position, camera and date; XMP; JFIF and its thumbnail; MPF and its
// secondary images; maker notes), comments, JPGn and reserved markers, and anything after EOI. Orientation goes back as an Exif APP1 of its own.
import { ascii, be16, concat, Malformed, slice, startsWith, u16 } from "./bytes.ts";
import { EXIF_HEADER, orientationOf, orientationTiff } from "./exif.ts";

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;

const isRst = (marker: number) => marker >= 0xd0 && marker <= 0xd7;
const isApp = (marker: number) => marker >= 0xe0 && marker <= 0xef;
/** SOF0 to SOF15 (0xC4, 0xC8 and 0xCC are DHT, JPG and DAC), then DNL, DQT, DRI, DHP and EXP (T.81 table B.1). */
const isCoding = (marker: number) =>
  (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8) || (marker >= 0xdb && marker <= 0xdf);

/** Whether an APPn segment's payload is one a decoder needs. */
function keepsApp(marker: number, payload: Uint8Array): boolean {
  if (marker === APP2) return startsWith(payload, "ICC_PROFILE\0");
  if (marker === APP14) return startsWith(payload, "Adobe");
  return false;
}

/** Where the entropy-coded data that starts at `from` ends: the index of the next marker's 0xFF. */
function scanEnd(bytes: Uint8Array, from: number): number {
  for (let i = from; i + 1 < bytes.byteLength; i++) {
    if (bytes[i] !== 0xff) continue;
    const next = bytes[i + 1] ?? 0;
    if (next === 0x00 || next === 0xff || isRst(next)) continue;
    return i;
  }
  throw new Malformed();
}

export function isJpeg(bytes: Uint8Array): boolean {
  return bytes[0] === 0xff && bytes[1] === SOI && bytes[2] === 0xff;
}

export function stripJpeg(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const kept: Uint8Array[] = [];
  let orientation: number | undefined;
  let scans = 0;
  let at = 2;
  for (;;) {
    if (bytes[at] !== 0xff) throw new Malformed();
    // Any number of 0xFF fill bytes may come before a marker (T.81 B.1.1.2).
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at];
    if (marker === undefined) throw new Malformed();
    at++;
    if (marker === EOI) break;
    if (isRst(marker) || marker === 0x01) {
      kept.push(Uint8Array.of(0xff, marker));
      continue;
    }
    const length = u16(bytes, at);
    if (length < 2) throw new Malformed();
    const segment = slice(bytes, at - 2, at + length);
    const payload = segment.subarray(4);
    at += length;
    if (marker === APP1 && startsWith(payload, EXIF_HEADER)) {
      // The first Exif block is the picture's own; any later one (a maker's) is dropped unread.
      orientation ??= orientationOf(payload);
      continue;
    }
    if (isApp(marker) ? !keepsApp(marker, payload) : !isCoding(marker) && marker !== SOS) continue;
    if (marker !== SOS) {
      kept.push(segment);
      continue;
    }
    const end = scanEnd(bytes, at);
    kept.push(segment, slice(bytes, at, end));
    at = end;
    scans++;
  }
  if (scans === 0) throw new Malformed();
  const exif: Uint8Array[] = [];
  if (orientation !== undefined && orientation !== 1) {
    const body = concat([ascii(EXIF_HEADER), orientationTiff(orientation)]);
    exif.push(Uint8Array.of(0xff, APP1), be16(body.byteLength + 2), body);
  }
  return concat([Uint8Array.of(0xff, SOI), ...exif, ...kept, Uint8Array.of(0xff, EOI)]);
}
