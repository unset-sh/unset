// What a file's first bytes say about animation, read before any decoder: libvips takes an animated PNG for its first
// frame and does not know an AVIF sequence by its brand. Only what lies whole inside the file counts; anything else is
// left to the decoder.

/** A four-character code as the big-endian number it is in a file. */
const code = (text: string) => [...text].reduce((value, character) => value * 256 + character.charCodeAt(0), 0);
const [PNG, PNG_END, ACTL, IDAT, FTYP, AVIS] = ["\x89PNG", "\r\n\x1a\n", "acTL", "IDAT", "ftyp", "avis"].map(code);

/** An animation control chunk of 8 bytes before the picture data makes a PNG animated (PNG, third edition). */
function isAnimatedPng(view: DataView): boolean {
  if (view.getUint32(0) !== PNG || view.getUint32(4) !== PNG_END) return false;
  // A chunk is its data's length, its type, the data and a checksum.
  for (let at = 8; at + 12 <= view.byteLength; at += 12 + view.getUint32(at)) {
    const length = view.getUint32(at);
    const type = view.getUint32(at + 4);
    if (type === IDAT || at + 12 + length > view.byteLength) return false;
    if (type === ACTL) return length === 8;
  }
  return false;
}

/**
 * The `avis` brand, major or compatible, marks an AVIF image sequence (AV1 Image File Format). A box whose size is
 * written the long way (1) or as "to the end" (0) is left to the decoder.
 */
function isAvifSequence(view: DataView): boolean {
  const size = view.getUint32(0);
  if (view.getUint32(4) !== FTYP || size > view.byteLength) return false;
  // The major brand at 8, the minor version at 12, the compatible brands from 16.
  for (let at = 8; at + 4 <= size; at += 4) {
    if (at !== 12 && view.getUint32(at) === AVIS) return true;
  }
  return false;
}

export function isAnimated(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 16) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return isAnimatedPng(view) || isAvifSequence(view);
}
