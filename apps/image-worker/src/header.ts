// What a file's first bytes say about animation, read before any decoder: libvips takes an animated PNG for its first
// frame and does not know an AVIF sequence by its brand.

const PNG_SIGNATURE = "\x89PNG\r\n\x1a\n";

const text = (bytes: Uint8Array, from: number, length: number) =>
  String.fromCharCode(...bytes.subarray(from, from + length));

/** An animation control chunk before the picture data makes a PNG animated (PNG, third edition, `acTL`). */
function isAnimatedPng(bytes: Uint8Array): boolean {
  if (text(bytes, 0, 8) !== PNG_SIGNATURE) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 8 <= bytes.byteLength; at += 12 + view.getUint32(at)) {
    const type = text(bytes, at + 4, 4);
    if (type === "acTL") return true;
    if (type === "IDAT") return false;
  }
  return false;
}

/** The `avis` brand, major or compatible, marks an AVIF image sequence (AV1 Image File Format, section 6). */
function isAvifSequence(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 16 || text(bytes, 4, 4) !== "ftyp") return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = Math.min(view.getUint32(0), bytes.byteLength);
  // The major brand, then past the minor version the compatible ones.
  for (let at = 8; at + 4 <= end; at += at === 8 ? 8 : 4) {
    if (text(bytes, at, 4) === "avis") return true;
  }
  return false;
}

export const isAnimated = (bytes: Uint8Array): boolean => isAnimatedPng(bytes) || isAvifSequence(bytes);
