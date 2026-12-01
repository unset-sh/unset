// The one Exif field a stripped picture keeps: Orientation (TIFF tag 0x0112), which says how to turn the stored pixels
// upright. Read from TIFF-structured Exif (JPEG APP1, PNG eXIf, WebP EXIF; "Exif\0\0" before it is skipped) and written
// back as a TIFF block holding that tag alone. TIFF 6.0 section 2 and Exif (CIPA DC-008) 4.6.2 give the layout: a
// byte-order mark ("II" little-endian, "MM" big-endian), 42, the offset of IFD0, then IFD0's 12-byte entries.
import { concat, Malformed, startsWith, u16, u32 } from "./bytes.ts";

const ORIENTATION_TAG = 0x0112;
const SHORT = 3;

/** JPEG's APP1 prefix, which some writers also put before WebP's and PNG's Exif (libvips does in WebP). */
export const EXIF_HEADER = "Exif\0\0";

/** The orientation `exif` records, 1 (upright) when it records none or one outside 1 to 8. */
export function orientationOf(exif: Uint8Array): number {
  const tiff = startsWith(exif, EXIF_HEADER) ? exif.subarray(EXIF_HEADER.length) : exif;
  try {
    let little: boolean;
    if (tiff[0] === 0x49 && tiff[1] === 0x49) little = true;
    else if (tiff[0] === 0x4d && tiff[1] === 0x4d) little = false;
    else return 1;
    if (u16(tiff, 2, little) !== 42) return 1;
    const ifd = u32(tiff, 4, little);
    const count = u16(tiff, ifd, little);
    for (let i = 0; i < count; i++) {
      const entry = ifd + 2 + i * 12;
      if (u16(tiff, entry, little) !== ORIENTATION_TAG) continue;
      if (u16(tiff, entry + 2, little) !== SHORT || u32(tiff, entry + 4, little) !== 1) return 1;
      const value = u16(tiff, entry + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
    return 1;
  } catch (cause) {
    // Exif that does not parse is dropped like any other, and the picture is taken as upright.
    if (cause instanceof Malformed) return 1;
    throw cause;
  }
}

/** A big-endian TIFF block whose IFD0 holds only `orientation`. */
export function orientationTiff(orientation: number): Uint8Array {
  return concat([
    Uint8Array.of(0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08),
    // One entry: Orientation, SHORT, count 1, the value left-aligned in its 4-byte field. Then no next IFD.
    Uint8Array.of(0x00, 0x01, 0x01, 0x12, 0x00, SHORT, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00),
    Uint8Array.of(0x00, 0x00, 0x00, 0x00),
  ]);
}
