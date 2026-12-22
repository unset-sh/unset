// One uploaded picture to the file a library image holds: one WebP of at most 1,500,000 bytes, upright, sRGB, no
// metadata. Only JPEG, PNG, WebP and AVIF are read. See docs/design.md.
import sharp, { type Metadata, type OutputInfo } from "sharp";
import { isAnimated } from "./header.ts";
import { allowOnly } from "./loaders.ts";

/** The most bytes an upload may have: a 30 MB camera photo. */
export const MAX_UPLOAD_BYTES = 30_000_000;
/** The most pixels a picture may have, and the longest side. */
const MAX_PIXELS = 70_000_000;
const MAX_SIDE = 12_000;
/** AVIF needs far more memory per pixel than the other formats, so it has its own cap (docs/design.md). */
const MAX_AVIF_PIXELS = 30_000_000;
/** A picture whose decode may need more than this runs alone. */
const HEAVY_BYTES = 400_000_000;
/** The longest side of the stored file. */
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
  | {
      readonly ok: true;
      readonly webp: Uint8Array;
      readonly width: number;
      readonly height: number;
    }
  | { readonly ok: false; readonly code: ConvertCode };

const refused = (code: ConvertCode): Converted => ({ ok: false, code });

/** Roughly what decoding takes, from the header: upper bounds on what was measured (docs/design.md). */
function decodeBytes({ format, width, height, isProgressive, channels, depth }: Metadata): number {
  const sample = depth === "uchar" ? 1 : 2;
  if (format === "heif") return width * height * (sample === 1 ? 19 : 26);
  return width * height * (isProgressive ? 2.5 * channels * sample : 5);
}

/** Waits for leave to decode; `heavy` asks to run alone. */
export type Admit = (heavy: boolean) => Promise<void>;

export async function convert(bytes: Uint8Array, admit: Admit = () => Promise.resolve()): Promise<Converted> {
  allowOnly([...READERS, HEIF_READER]);
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return refused("too_large");
  if (isAnimated(bytes)) return refused("animated");
  const options = { limitInputPixels: MAX_PIXELS, failOn: "error", autoOrient: true } as const;
  let metadata: Metadata;
  try {
    // Only the header is read here, with no limit, so that too many pixels is answered as such below.
    metadata = await sharp(bytes, { ...options, limitInputPixels: false }).metadata();
  } catch {
    // A blocked loader and bytes no loader recognises both fail here, before any pixel is decoded.
    return refused("unsupported");
  }
  if (!["jpeg", "png", "webp", "heif"].includes(metadata.format)) return refused("unsupported");
  if (metadata.format === "heif" && metadata.compression !== "av1") return refused("unsupported");
  if ((metadata.pages ?? 1) > 1) return refused("animated");
  const { width, height } = metadata;
  const maxPixels = metadata.format === "heif" ? MAX_AVIF_PIXELS : MAX_PIXELS;
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > maxPixels) return refused("too_large");
  await admit(decodeBytes(metadata) > HEAVY_BYTES);
  // Decoded and resized once; each quality below only encodes these pixels.
  let pixels: { data: Buffer; info: OutputInfo };
  try {
    pixels = await sharp(bytes, options)
      .resize(LONGEST_SIDE, LONGEST_SIDE, { fit: "inside", withoutEnlargement: true })
      .toColourspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch {
    return refused("unreadable");
  }
  const { data, info } = pixels;
  const raw = { width: info.width, height: info.height, channels: info.channels };
  for (const quality of QUALITIES) {
    const webp = await sharp(data, { raw }).webp({ quality }).toBuffer();
    if (webp.byteLength <= MAX_WEBP_BYTES) {
      return { ok: true, webp: new Uint8Array(webp), width: info.width, height: info.height };
    }
  }
  return refused("too_detailed");
}
