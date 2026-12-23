// AVIF: Exif, XMP and thumbnails are items found through `meta`, so they are overwritten in place (zeros, or an empty
// Exif block) and every offset stays valid. Coded image data is untouched. See docs/formats.md.
import { Animated, ascii, fourcc, Malformed, u16, u32, u64 } from "./bytes.ts";

type Box = { readonly type: string; readonly start: number; readonly body: number; readonly end: number };

/** The boxes in `bytes[from, to)`, in order, one at a time: a file can hold millions of empty ones. */
function* boxes(bytes: Uint8Array, from: number, to: number): Generator<Box> {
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
    yield { type, start: at, body, end: at + size };
    at += size;
  }
}

/** The first box of each of the `wanted` types in `bytes[from, to)`, once all of them parse. */
function firstOf(bytes: Uint8Array, from: number, to: number, wanted: ReadonlySet<string>): Map<string, Box> {
  const found = new Map<string, Box>();
  for (const box of boxes(bytes, from, to)) if (wanted.has(box.type) && !found.has(box.type)) found.set(box.type, box);
  return found;
}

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

const XMP_TYPE = ascii("application/rdf+xml\0");

/** What an item's bytes become: an empty Exif block, spaces (XMP), or zeros. */
type Blanked = "exif" | "xmp" | "zeros";

/** More metadata items and thumbnails than any picture has: one of each kind is usual. */
const MAX_METADATA_ITEMS = 1_000;

function mark(items: Map<number, Blanked>, id: number, as: Blanked): void {
  items.set(id, as);
  if (items.size > MAX_METADATA_ITEMS) throw new Malformed();
}

/** The items `iinf` lists that carry metadata rather than a picture: Exif, `mime` and `uri ` items. */
function metadataItems(bytes: Uint8Array, iinf: Box): Map<number, Blanked> {
  const version = bytes[iinf.body];
  const count = version === 0 ? u16(bytes, iinf.body + 4) : u32(bytes, iinf.body + 4);
  let entries = 0;
  const items = new Map<number, Blanked>();
  for (const infe of boxes(bytes, iinf.body + (version === 0 ? 6 : 8), iinf.end)) {
    if (infe.type !== "infe") continue;
    entries++;
    const infeVersion = bytes[infe.body];
    // Versions 0 and 1 carry no item type; HEIF requires 2 or 3 so refuse the others.
    if (infeVersion !== 2 && infeVersion !== 3) throw new Malformed();
    let at = infe.body + 4;
    const id = infeVersion === 2 ? u16(bytes, at) : u32(bytes, at);
    at += (infeVersion === 2 ? 2 : 4) + 2;
    const type = fourcc(bytes, at);
    if (type === "Exif") mark(items, id, "exif");
    else if (type === "uri ") mark(items, id, "zeros");
    else if (type === "mime") {
      const contentType = afterString(bytes, at + 4, infe.end);
      mark(items, id, XMP_TYPE.every((byte, i) => bytes[contentType + i] === byte) ? "xmp" : "zeros");
    }
  }
  if (entries !== count) throw new Malformed();
  return items;
}

/** Adds the items that are another item's thumbnail: the `from` of each `thmb` reference in `iref`. */
function addThumbnails(bytes: Uint8Array, iref: Box, items: Map<number, Blanked>): void {
  const wide = bytes[iref.body] === 1;
  for (const reference of boxes(bytes, iref.body + 4, iref.end)) {
    if (reference.type === "thmb") mark(items, wide ? u32(bytes, reference.body) : u16(bytes, reference.body), "zeros");
  }
}

type Range = { readonly id: number; readonly start: number; readonly end: number };

/** Each `wanted` item's byte ranges in the file, from `iloc` (in the file itself or in `idat`), one at a time. */
function* extentsOf(
  bytes: Uint8Array,
  iloc: Box,
  idat: Box | undefined,
  wanted: { has(id: number): boolean },
): Generator<Range> {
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
  let covered = 0;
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
    // An item of one extent may leave its offset and length to the base offset and the file's end. More of them would
    // all be the same bytes, and take none in the file.
    if (extents > 1 && indexSize + offsetSize + lengthSize === 0) throw new Malformed();
    for (let e = 0; e < extents; e++) {
      at += indexSize;
      const offset = sized(bytes, at, offsetSize);
      at += offsetSize;
      const length = sized(bytes, at, lengthSize);
      at += lengthSize;
      if (at > iloc.end) throw new Malformed();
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
      // Ranges that add up to more than the file lie over each other, and blanking them could go on without an end.
      covered += end - start;
      if (covered > bytes.byteLength) throw new Malformed();
      yield { id, start, end };
    }
    if (at > iloc.end) throw new Malformed();
  }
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

const FREE = ascii("free");

/** Turns `box` into a `free` box of zeros, in `out`, keeping its size. */
function blank(out: Uint8Array, box: Box): void {
  out.set(FREE, box.start + 4);
  out.fill(0, box.body, box.end);
}

export function stripAvif(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const top = firstOf(bytes, 0, bytes.byteLength, new Set(["moov", "meta"]));
  if (top.has("moov")) throw new Animated();
  const meta = top.get("meta");
  if (meta === undefined) throw new Malformed();
  const inside = firstOf(bytes, meta.body + 4, meta.end, IN_META);
  const [iinf, iloc, iref, iprp] = ["iinf", "iloc", "iref", "iprp"].map((type) => inside.get(type));
  if (iinf === undefined || iloc === undefined) throw new Malformed();
  const items = metadataItems(bytes, iinf);
  if (iref !== undefined) addThumbnails(bytes, iref, items);

  const out = bytes.slice();
  const started = new Set<number>();
  for (const range of extentsOf(bytes, iloc, inside.get("idat"), items)) {
    const kind = items.get(range.id);
    out.fill(kind === "xmp" ? 0x20 : 0, range.start, range.end);
    // The empty block starts an Exif item's first extent; later extents of the same item stay zeros.
    if (kind === "exif" && !started.has(range.id)) {
      out.set(EMPTY_EXIF.subarray(0, range.end - range.start), range.start);
    }
    started.add(range.id);
  }
  const blankOthers = (from: number, to: number, kept: ReadonlySet<string>) => {
    for (const box of boxes(bytes, from, to)) if (!kept.has(box.type)) blank(out, box);
  };
  blankOthers(0, bytes.byteLength, TOP);
  blankOthers(meta.body + 4, meta.end, IN_META);
  const ipco = iprp && firstOf(bytes, iprp.body, iprp.end, new Set(["ipco"])).get("ipco");
  if (ipco !== undefined) blankOthers(ipco.body, ipco.end, PROPERTIES);
  return out;
}
