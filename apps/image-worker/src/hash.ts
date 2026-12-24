// The PDQ hash of a converted WebP, taken in its own process apart from the decoder that read the upload, with every
// libvips loader blocked but WebP's. See docs/design.md.
import sharp from "sharp";
import { allowOnly } from "./loaders.ts";
import { pdq, type PdqHash } from "./pdq.ts";

/** The side the stored file is shrunk to before hashing, as the PDQ reference does. */
const HASH_SIDE = 512;
const WEBP_READER = "VipsForeignLoadWebpBuffer";

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

/** Whether `bytes` start as a WebP file does: a RIFF container of type WEBP. */
export const isWebp = (bytes: Uint8Array) =>
  bytes.byteLength >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP";

/** Below this quality a hash says too little to match on: PDQ's own guidance, and the API's MIN_QUALITY. */
const GOOD_QUALITY = 50;

/**
 * The hashes of the stored file, that of its stored colours first; with transparency, also as it shows on white, on black
 * and on middle grey: another app may show it on any colour. A faint picture's quality is the one it has with its contrast stretched, so it is matched like any other.
 * Undefined for anything that is not a single-frame WebP.
 */
export async function hashWebp(bytes: Uint8Array): Promise<readonly PdqHash[] | undefined> {
  allowOnly([WEBP_READER]);
  if (!isWebp(bytes)) return undefined;
  const { format, pages = 1, hasAlpha } = await sharp(bytes, { failOn: "error" }).metadata();
  if (format !== "webp" || pages > 1) return undefined;
  const hashes: PdqHash[] = [];
  for (const background of hasAlpha ? [undefined, "#fff", "#000", "#808080"] : [undefined]) {
    const stored = sharp(bytes, { failOn: "error" });
    const { data, info } = await (background === undefined ? stored : stored.flatten({ background }))
      .resize(HASH_SIDE, HASH_SIDE, { fit: "inside", withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const hash = (stretched: boolean) =>
      pdq(new Uint8Array(data), info.width, info.height, info.channels, { stretched });
    const plain = hash(false);
    hashes.push(plain.quality < GOOD_QUALITY ? hash(true) : plain);
  }
  return hashes;
}
