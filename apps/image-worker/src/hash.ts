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

/** The hash of the very pixels the stored file shows; undefined for anything that is not a single-frame WebP. */
export async function hashWebp(bytes: Uint8Array): Promise<PdqHash | undefined> {
  allowOnly([WEBP_READER]);
  if (!isWebp(bytes)) return undefined;
  const image = sharp(bytes, { failOn: "error" });
  const metadata = await image.metadata();
  if (metadata.format !== "webp" || (metadata.pages ?? 1) > 1) return undefined;
  const { data, info } = await image
    .resize(HASH_SIDE, HASH_SIDE, { fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return pdq(new Uint8Array(data), info.width, info.height, info.channels);
}
