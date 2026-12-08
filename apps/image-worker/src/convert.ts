// One uploaded picture to the file a library image holds (sh.unset.embed.image: one image/webp blob of at most
// 1,500,000 bytes, and its pixel size). sharp 0.35.5 (https://sharp.pixelplumbing.com/api-constructor and
// /api-output, read in node_modules/sharp/lib/index.d.ts) decodes it under a pixel cap, turns it upright from its
// orientation tag, fits it inside 2560 px without enlarging it, converts it to sRGB and writes WebP, which carries no
// metadata unless asked to (`keepMetadata`, never called here). Only JPEG, PNG, WebP and AVIF are read: every other
// libvips loader is blocked (sharp.block, since 0.32.4), so GIF, TIFF, SVG, PDF, RAW and HEIC never reach a decoder.
// The output follows our lexicon, not a JPEG main version.
import sharp, { type Metadata, type OutputInfo } from "sharp";

/** The most bytes an upload may have: a 30 MB camera photo. */
export const MAX_UPLOAD_BYTES = 30_000_000;
/** The most pixels a picture may have, and the longest side. */
const MAX_PIXELS = 70_000_000;
const MAX_SIDE = 12_000;
/** The longest side of the stored file, and the most a caller may ask for. */
export const LONGEST_SIDE = 2560;
/** sh.unset.embed.image `image.maxSize`. */
export const MAX_WEBP_BYTES = 1_500_000;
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
  | { readonly ok: true; readonly webp: Uint8Array; readonly width: number; readonly height: number }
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
      return { ok: true, webp: new Uint8Array(output.data), width: output.info.width, height: output.info.height };
    }
  }
  return refused("too_detailed");
}
