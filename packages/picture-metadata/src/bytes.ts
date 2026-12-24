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

/** Big-endian 16 and 32 bit reads (JPEG, PNG, ISOBMFF), and little-endian ones (WebP's RIFF). */
export function u16(bytes: Uint8Array, at: number, little = false): number {
  if (at < 0 || at + 2 > bytes.byteLength) throw new Malformed();
  const [first, second] = [bytes[at] as number, bytes[at + 1] as number];
  return little ? first | (second << 8) : (first << 8) | second;
}
export function u32(bytes: Uint8Array, at: number, little = false): number {
  if (at < 0 || at + 4 > bytes.byteLength) throw new Malformed();
  const [low, high] = little ? [at, at + 2] : [at + 2, at];
  return u16(bytes, high, little) * 0x10000 + u16(bytes, low, little);
}
/** A 64 bit size, refused past what a file in memory can have. */
export function u64(bytes: Uint8Array, at: number): number {
  if (at < 0 || at + 8 > bytes.byteLength) throw new Malformed();
  const size = u32(bytes, at) * 0x100000000 + u32(bytes, at + 4);
  if (!Number.isSafeInteger(size)) throw new Malformed();
  return size;
}

/** The four ASCII letters at `at` (a chunk or box type). */
export function fourcc(bytes: Uint8Array, at: number): string {
  if (at < 0 || at + 4 > bytes.byteLength) throw new Malformed();
  const [a, b, c, d] = [bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]] as [number, number, number, number];
  return String.fromCharCode(a, b, c, d);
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

/** The most a stripped picture gains on the original: its orientation, in a block of its own. */
const ADDED = 64;

/**
 * A stripped copy as it is written. A walker appends each part it keeps at once, so a file of millions of tiny parts
 * takes no more memory than its own size.
 */
export class Copy {
  readonly #original: Uint8Array;
  readonly #out: Uint8Array<ArrayBuffer>;
  #length = 0;

  constructor(original: Uint8Array) {
    this.#original = original;
    this.#out = new Uint8Array(original.byteLength + ADDED);
  }
  get length(): number {
    return this.#length;
  }
  /** Copies the original's bytes from `start` to `end`. */
  keep(start: number, end: number): void {
    if (start < 0 || end < start || end > this.#original.byteLength) throw new Malformed();
    // A view for each of millions of parts of a few bytes would itself take more memory than the file.
    if (end - start > 64) return this.append(this.#original.subarray(start, end));
    for (let at = start; at < end; at++) this.byte(this.#original[at] as number);
  }
  byte(value: number): void {
    this.#out[this.#length++] = value;
  }
  at(at: number): number | undefined {
    return at < this.#length ? this.#out[at] : undefined;
  }
  replace(at: number, value: number): void {
    this.#out[at] = value;
  }
  append(part: Uint8Array): void {
    this.#out.set(part, this.#length);
    this.#length += part.byteLength;
  }
  /** Puts `part` at `at`, moving what follows. */
  insert(at: number, part: Uint8Array): void {
    this.#out.copyWithin(at + part.byteLength, at, this.#length);
    this.#out.set(part, at);
    this.#length += part.byteLength;
  }
  /** What was written: a view, since a copy would hold a large picture's memory twice. */
  done(): Uint8Array<ArrayBuffer> {
    return this.#out.subarray(0, this.#length);
  }
}
