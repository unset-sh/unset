// One uploaded picture to the file a library image holds: one WebP of at most 1,500,000 bytes, upright, sRGB, no
// metadata. Only JPEG, PNG, WebP and AVIF are read. See docs/design.md.
import sharp, { type Metadata, type OutputInfo } from "sharp";
import { pdq, type PdqHash } from "./pdq.ts";

/** The most bytes an upload may have: a 30 MB camera photo. */
export const MAX_UPLOAD_BYTES = 30_000_000;
/** The most pixels a picture may have, and the longest side. */
const MAX_PIXELS = 70_000_000;
const MAX_SIDE = 12_000;
/** The longest side of the stored file, and the most a caller may ask for. */
export const LONGEST_SIDE = 2560;
/** sh.unset.embed.image `image.maxSize`. */
export const MAX_WEBP_BYTES = 1_500_000;
/** The side the stored file is shrunk to before hashing, as the PDQ reference does. */
const HASH_SIDE = 512;
/** Qualities tried in turn until the file fits; a picture that fits at none is refused. */
const QUALITIES = [85, 80, 75, 70, 65, 60] as const;

/** The loaders left open, for a picture passed as bytes (libvips operation names, sharp's `block` docs). */
const READERS = ["VipsForeignLoadJpegBuffer", "VipsForeignLoadPngBuffer", "VipsForeignLoadWebpBuffer"];
/** AVIF is read by the HEIF loader, which also reads HEIC; HEIC is refused by its compression before decoding. */
const HEIF_READER = "VipsForeignLoadHeifBuffer";

/**
 * `unsupported`: not one of the four formats, or HEIC. `animated`: more than one frame. `too_large`: past the pixel
 * cap or the longest side. `unreadable`: a file in an accepted format that does not decode. `too_detailed`: no
 * quality fits the size limit.
 */
export type ConvertCode = "unsupported" | "animated" | "too_large" | "unreadable" | "too_detailed";
export type Converted =
  | {
      readonly ok: true;
      readonly webp: Uint8Array;
      readonly width: number;
      readonly height: number;
      readonly pdq: PdqHash;
    }
  | { readonly ok: false; readonly code: ConvertCode };

let locked = false;
/** Blocks every loader but the four, once per process. */
function lockReaders(): void {
  if (locked) return;
  sharp.block({ operation: ["VipsForeignLoad"] });
  sharp.unblock({ operation: [...READERS, HEIF_READER] });
  // One job per process: no decoded pixels kept between jobs, one thread per operation.
  sharp.cache(false);
  sharp.concurrency(1);
  locked = true;
}

const refused = (code: ConvertCode): Converted => ({ ok: false, code });

/** `longestSide` shrinks the output further, for a thumbnail; it never enlarges a picture. */
export async function convert(bytes: Uint8Array, longestSide = LONGEST_SIDE): Promise<Converted> {
  lockReaders();
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return refused("too_large");
  const options = { limitInputPixels: MAX_PIXELS, failOn: "error", autoOrient: true } as const;
  let metadata: Metadata;
  try {
    metadata = await sharp(bytes, options).metadata();
  } catch {
    // A blocked loader and bytes no loader recognises both fail here, before any pixel is decoded.
    return refused("unsupported");
  }
  if (!["jpeg", "png", "webp", "heif"].includes(metadata.format)) return refused("unsupported");
  if (metadata.format === "heif" && metadata.compression !== "av1") return refused("unsupported");
  if ((metadata.pages ?? 1) > 1) return refused("animated");
  const { width, height } = metadata;
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) return refused("too_large");
  for (const quality of QUALITIES) {
    let output: { data: Buffer; info: OutputInfo };
    try {
      output = await sharp(bytes, options)
        .resize(longestSide, longestSide, { fit: "inside", withoutEnlargement: true })
        .toColourspace("srgb")
        .webp({ quality })
        .toBuffer({ resolveWithObject: true });
    } catch {
      return refused("unreadable");
    }
    if (output.data.byteLength <= MAX_WEBP_BYTES) {
      const { info, data } = output;
      return { ok: true, webp: new Uint8Array(data), width: info.width, height: info.height, pdq: await hashOf(data) };
    }
  }
  return refused("too_detailed");
}

/** The PDQ hash of the stored file itself, so a match holds for the very pixels a member's picture shows. */
async function hashOf(webp: Buffer): Promise<PdqHash> {
  const { data, info } = await sharp(webp)
    .resize(HASH_SIDE, HASH_SIDE, { fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return pdq(new Uint8Array(data), info.width, info.height, info.channels);
}
