// Bounds-checked reading for the format walkers. Every read past the end, or a length that does not fit, throws
// `Malformed`, which stripMetadata (index.ts) answers as `unreadable`: a file that does not parse is never sent on
// half-stripped.

/** A file that does not follow its format's structure. */
export class Malformed extends Error {}
/** A moving picture: refused here as the image worker refuses it, so its frames are never sent. */
export class Animated extends Error {}

/** `bytes[start, end)`, or Malformed when the range is not whole numbers inside them. */
export function slice(bytes: Uint8Array, start: number, end: number): Uint8Array {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) throw new Malformed();
  if (start < 0 || end < start || end > bytes.byteLength) throw new Malformed();
  return bytes.subarray(start, end);
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Big-endian 16 and 32 bit reads (JPEG, PNG, ISOBMFF), and little-endian ones (WebP's RIFF). */
export function u16(bytes: Uint8Array, at: number, little = false): number {
  if (at < 0 || at + 2 > bytes.byteLength) throw new Malformed();
  return view(bytes).getUint16(at, little);
}
export function u32(bytes: Uint8Array, at: number, little = false): number {
  if (at < 0 || at + 4 > bytes.byteLength) throw new Malformed();
  return view(bytes).getUint32(at, little);
}
/** A 64 bit size, refused past what a file in memory can have. */
export function u64(bytes: Uint8Array, at: number): number {
  if (at < 0 || at + 8 > bytes.byteLength) throw new Malformed();
  const size = view(bytes).getBigUint64(at);
  if (size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Malformed();
  return Number(size);
}

/** The four ASCII letters at `at` (a chunk or box type). */
export function fourcc(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(...slice(bytes, at, at + 4));
}

/** Whether `bytes` holds `ascii` at `at`. */
export function startsWith(bytes: Uint8Array, ascii: string, at = 0): boolean {
  if (at + ascii.length > bytes.byteLength) return false;
  for (let i = 0; i < ascii.length; i++) if (bytes[at + i] !== ascii.charCodeAt(i)) return false;
  return true;
}

/** The parts, one after another, in a new array. */
export function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

export function be16(value: number): Uint8Array {
  return Uint8Array.of(value >>> 8, value & 0xff);
}
export function be32(value: number): Uint8Array {
  return Uint8Array.of(value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}
export function le32(value: number): Uint8Array {
  return Uint8Array.of(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24);
}
export function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}
