// AVIF: an ISO base media file. Its Exif and XMP are items of their own, found through the `meta` box, and other boxes
// can carry text (`uuid` XMP, `xml `, `free`). Removing anything would mean rewriting the item tables and every offset
// after it, so bytes are overwritten in place instead, and every offset stays valid:
// - an Exif item becomes an empty Exif block (no tags) padded with zeros; every other `mime` item (XMP among them),
//   every `uri ` item and every thumbnail (an `iref` `thmb` from it) becomes zeros;
// - a box outside the allow-lists below, at the top level, in `meta` or among the item properties in `ipco`, becomes
//   a `free` box of zeros.
// No coded image data is touched (so AV1 metadata OBUs inside it stay: the image worker re-encodes without them).
// Orientation is not Exif's in AVIF: the `irot` and `imir` properties carry it, and they are kept. A sequence (`moov`)
// is refused as a moving picture.
//
// Box layout from ISO/IEC 14496-12 as libheif 1.x reads it (github.com/strukturag/libheif, libheif/box.cc,
// Box_iloc::parse, Box_infe::parse, Box_iinf::parse and Box_iref::parse, read 2026-12-01): a box is a 32-bit size
// (1: a 64-bit size follows the type; 0: to the end of the file) and a type. `iinf` lists items (`infe`, version 2 or
// 3: id, protection, type, name, and for `mime` a content type). `iloc` places each item's extents. `iref` holds one
// box per reference type: from an item to items. The AVIF brands and the Exif item come from AV1 Image File Format
// v1.2.0 (github.com/AOMediaCodec/av1-avif index.bs).
import { Animated, ascii, fourcc, Malformed, u16, u32, u64 } from "./bytes.ts";

type Box = { readonly type: string; readonly start: number; readonly body: number; readonly end: number };

/** The boxes in `bytes[from, to)`, in order. */
function boxes(bytes: Uint8Array, from: number, to: number): Box[] {
  const found: Box[] = [];
  let at = from;
  while (at < to) {
    let size = u32(bytes, at);
    const type = fourcc(bytes, at + 4);
    let body = at + 8;
    if (size === 1) {
      size = u64(bytes, at + 8);
      body = at + 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < body - at || at + size > to) throw new Malformed();
    found.push({ type, start: at, body, end: at + size });
    at += size;
  }
  return found;
}

const child = (all: Box[], type: string) => all.find((box) => box.type === type);

/** A big-endian unsigned integer of `size` bytes (0, 4 or 8), as iloc's sizes allow. */
function sized(bytes: Uint8Array, at: number, size: number): number {
  if (size === 0) return 0;
  if (size === 4) return u32(bytes, at);
  if (size === 8) return u64(bytes, at);
  throw new Malformed();
}

/** Where the field after the null-terminated string at `at` starts. */
function afterString(bytes: Uint8Array, at: number, end: number): number {
  let stop = at;
  while (stop < end && bytes[stop] !== 0) stop++;
  if (stop >= end) throw new Malformed();
  return stop + 1;
}

const XMP_TYPE = "application/rdf+xml\0";

/** What an item's bytes become: an empty Exif block, spaces (XMP), or zeros. */
type Blanked = "exif" | "xmp" | "zeros";

/** The items `iinf` lists that carry metadata rather than a picture: Exif, `mime` and `uri ` items. */
function metadataItems(bytes: Uint8Array, iinf: Box): Map<number, Blanked> {
  const version = bytes[iinf.body];
  const count = version === 0 ? u16(bytes, iinf.body + 4) : u32(bytes, iinf.body + 4);
  const entries = boxes(bytes, iinf.body + (version === 0 ? 6 : 8), iinf.end).filter((box) => box.type === "infe");
  if (entries.length !== count) throw new Malformed();
  const items = new Map<number, Blanked>();
  for (const infe of entries) {
    const infeVersion = bytes[infe.body];
    // Versions 0 and 1 carry no item type; HEIF requires 2 or 3 (libheif Box_infe::parse), so refuse the others.
    if (infeVersion !== 2 && infeVersion !== 3) throw new Malformed();
    let at = infe.body + 4;
    const id = infeVersion === 2 ? u16(bytes, at) : u32(bytes, at);
    at += (infeVersion === 2 ? 2 : 4) + 2;
    const type = fourcc(bytes, at);
    if (type === "Exif") items.set(id, "exif");
    else if (type === "uri ") items.set(id, "zeros");
    else if (type === "mime") {
      const contentType = afterString(bytes, at + 4, infe.end);
      items.set(id, startsWithText(bytes, contentType, XMP_TYPE) ? "xmp" : "zeros");
    }
  }
  return items;
}

const startsWithText = (bytes: Uint8Array, at: number, text: string) =>
  ascii(text).every((byte, i) => bytes[at + i] === byte);

/** The items that are another item's thumbnail: the `from` of each `thmb` reference in `iref`. */
function thumbnails(bytes: Uint8Array, iref: Box | undefined): number[] {
  if (iref === undefined) return [];
  const wide = bytes[iref.body] === 1;
  const found: number[] = [];
  for (const reference of boxes(bytes, iref.body + 4, iref.end)) {
    if (reference.type === "thmb") found.push(wide ? u32(bytes, reference.body) : u16(bytes, reference.body));
  }
  return found;
}

/** Each listed item's byte ranges in the file, from `iloc` (in the file itself or in `idat`). */
function extentsOf(bytes: Uint8Array, iloc: Box, idat: Box | undefined, wanted: ReadonlySet<number>) {
  const version = bytes[iloc.body] ?? 0;
  if (version > 2) throw new Malformed();
  let at = iloc.body + 4;
  const sizes = u16(bytes, at);
  at += 2;
  const offsetSize = sizes >>> 12;
  const lengthSize = (sizes >>> 8) & 0xf;
  const baseSize = (sizes >>> 4) & 0xf;
  const indexSize = version === 0 ? 0 : sizes & 0xf;
  const count = version < 2 ? u16(bytes, at) : u32(bytes, at);
  at += version < 2 ? 2 : 4;
  const ranges: { id: number; start: number; end: number }[] = [];
  for (let i = 0; i < count; i++) {
    const id = version < 2 ? u16(bytes, at) : u32(bytes, at);
    at += version < 2 ? 2 : 4;
    let method = 0;
    if (version >= 1) {
      method = u16(bytes, at) & 0xf;
      at += 2;
    }
    const reference = u16(bytes, at);
    at += 2;
    const base = sized(bytes, at, baseSize);
    at += baseSize;
    const extents = u16(bytes, at);
    at += 2;
    for (let e = 0; e < extents; e++) {
      at += indexSize;
      const offset = sized(bytes, at, offsetSize);
      at += offsetSize;
      const length = sized(bytes, at, lengthSize);
      at += lengthSize;
      if (!wanted.has(id)) continue;
      // Method 0 places bytes in this file, method 1 in `idat`; anything else (another file, another item) cannot
      // be overwritten here, so the picture is refused rather than sent with its metadata.
      if (reference !== 0 || (method !== 0 && method !== 1)) throw new Malformed();
      if (method === 1 && idat === undefined) throw new Malformed();
      const [origin, limit] = method === 1 && idat !== undefined ? [idat.body, idat.end] : [0, bytes.byteLength];
      const start = origin + base + offset;
      // A length of 0 means "to the end of the file" (or of `idat`).
      const end = length === 0 ? limit : start + length;
      if (start < origin || end < start || end > limit) throw new Malformed();
      ranges.push({ id, start, end });
    }
    if (at > iloc.end) throw new Malformed();
  }
  return ranges;
}

/** An Exif item's payload with no tags: a zero TIFF-header offset, then an empty big-endian IFD0. */
const EMPTY_EXIF = Uint8Array.of(0, 0, 0, 0, 0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 0x08, 0, 0, 0, 0, 0, 0);

export function isAvif(bytes: Uint8Array): boolean {
  try {
    // The file starts with `ftyp`: its size, then the major brand, the minor version and the compatible brands.
    const [ftyp] = boxes(bytes, 0, u32(bytes, 0));
    if (ftyp?.type !== "ftyp") return false;
    for (let at = ftyp.body; at + 4 <= ftyp.end; at += 4) {
      if (at === ftyp.body + 4) continue;
      const brand = fourcc(bytes, at);
      if (brand === "avif" || brand === "avis") return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** The boxes kept as they are at the top level, in `meta` and in `ipco` (the item properties AVIF and HEIF define). */
const TOP = new Set(["ftyp", "meta", "mdat"]);
const IN_META = new Set(["hdlr", "pitm", "iloc", "iinf", "iref", "iprp", "idat", "dinf", "grpl"]);
const PROPERTIES = new Set([
  "ispe",
  "pixi",
  "av1C",
  "colr",
  "irot",
  "imir",
  "clap",
  "pasp",
  "auxC",
  "clli",
  "mdcv",
  "cclv",
  "amve",
  "a1op",
  "a1lx",
  "lsel",
]);

/** Turns `box` into a `free` box of zeros, in `out`, keeping its size. */
function blank(out: Uint8Array, box: Box): void {
  out.set(ascii("free"), box.start + 4);
  out.fill(0, box.body, box.end);
}

export function stripAvif(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const top = boxes(bytes, 0, bytes.byteLength);
  if (child(top, "moov") !== undefined) throw new Animated();
  const meta = child(top, "meta");
  if (meta === undefined) throw new Malformed();
  const inside = boxes(bytes, meta.body + 4, meta.end);
  const iinf = child(inside, "iinf");
  const iloc = child(inside, "iloc");
  if (iinf === undefined || iloc === undefined) throw new Malformed();
  const items = metadataItems(bytes, iinf);
  for (const id of thumbnails(bytes, child(inside, "iref"))) items.set(id, "zeros");
  const ranges = extentsOf(bytes, iloc, child(inside, "idat"), new Set(items.keys()));
  const iprp = child(inside, "iprp");
  const ipco = iprp === undefined ? undefined : child(boxes(bytes, iprp.body, iprp.end), "ipco");

  const out = bytes.slice();
  const started = new Set<number>();
  for (const range of ranges) {
    const kind = items.get(range.id);
    out.fill(kind === "xmp" ? 0x20 : 0, range.start, range.end);
    // The empty block starts an Exif item's first extent; later extents of the same item stay zeros.
    if (kind === "exif" && !started.has(range.id)) {
      out.set(EMPTY_EXIF.subarray(0, range.end - range.start), range.start);
    }
    started.add(range.id);
  }
  for (const box of top) if (!TOP.has(box.type)) blank(out, box);
  for (const box of inside) if (!IN_META.has(box.type)) blank(out, box);
  for (const box of ipco === undefined ? [] : boxes(bytes, ipco.body, ipco.end)) {
    if (!PROPERTIES.has(box.type)) blank(out, box);
  }
  return out;
}
