// A library image is one sh.unset.embed.image record holding one processed file; each use of it may put a crop window
// on it (sh.unset.embed.defs#crop). The shapes and limits are the lexicons', through the code @unset-sh/lexicons
// generates (packages/lexicons). The lexicon cannot say that a window fits the image and matches its aspect in pixels;
// acceptedCrop does, and readers show the full frame for a window that fails.
import { blobCid, bytesMatchCid, fromJson, sh } from "@unset-sh/lexicons";

const defs = sh.unset.embed.defs;
const image = sh.unset.embed.image;

/** Parts of the image width or height that make the whole of it. */
const BASIS = 10000;

export type Aspect = sh.unset.embed.defs.Crop["aspect"];
/** A crop window: the five lexicon fields and nothing else. */
export type Crop = Readonly<Omit<sh.unset.embed.defs.Crop, "$type">>;
/** The stored file's exact size, from the image record's aspectRatio. */
export type Pixels = { readonly width: number; readonly height: number };

/** Width to height of each aspect. */
const ASPECT: Readonly<Record<Aspect, readonly [bigint, bigint]>> = {
  "1:1": [1n, 1n],
  "16:9": [16n, 9n],
  "9:16": [9n, 16n],
};

const isCount = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

/**
 * The window when it fits inside the image and its pixel proportion is exactly its aspect; undefined when it does
 * not, which readers show as the full frame. The products are compared as bigints, so no rounding can pass a window.
 */
export function acceptedCrop<C extends Crop>(pixels: Pixels, crop: C): C | undefined {
  if (!isCount(pixels.width, 1, Number.MAX_SAFE_INTEGER) || !isCount(pixels.height, 1, Number.MAX_SAFE_INTEGER)) {
    return undefined;
  }
  const { x, y, width, height } = crop;
  if (!isCount(x, 0, BASIS - 1) || !isCount(y, 0, BASIS - 1)) return undefined;
  if (!isCount(width, 1, BASIS - x) || !isCount(height, 1, BASIS - y)) return undefined;
  const ratio = ASPECT[crop.aspect];
  if (ratio === undefined) return undefined;
  const [across, down] = ratio;
  const shown = down * BigInt(width) * BigInt(pixels.width);
  const wanted = across * BigInt(height) * BigInt(pixels.height);
  return shown === wanted ? crop : undefined;
}

/** A crop from untrusted input, checked by the generated validator; any other property is dropped. */
export function parseCrop(raw: unknown): { ok: true; crop: Crop } | { ok: false; code: "crop_invalid" } {
  let result;
  try {
    result = defs.crop.$safeParse(fromJson(raw));
  } catch {
    return { ok: false, code: "crop_invalid" };
  }
  if (!result.success) return { ok: false, code: "crop_invalid" };
  const { aspect, x, y, width, height } = result.value;
  return { ok: true, crop: { aspect, x, y, width, height } };
}

/** An image record from untrusted input: one image/webp blob within the size limit, its pixel size and createdAt. */
export function parseImageRecord(
  raw: unknown,
): { ok: true; record: sh.unset.embed.image.Main } | { ok: false; code: "record_invalid" } {
  let result;
  try {
    result = image.$safeParse(fromJson(raw));
  } catch {
    return { ok: false, code: "record_invalid" };
  }
  return result.success ? { ok: true, record: result.value } : { ok: false, code: "record_invalid" };
}

/** An uploaded file as the PDS answers it (https://atproto.com/specs/data-model, "blob"), in its JSON form. */
export type StoredFile = {
  readonly $type: "blob";
  readonly ref: { readonly $link: string };
  readonly mimeType: string;
  readonly size: number;
};

/**
 * A new library image for an uploaded file: the record's JSON, or undefined when it breaks the lexicon (a file that is
 * not image/webp or is too large, a size that is not whole pixels, a createdAt that is not a datetime).
 */
export function newImageRecord(
  file: StoredFile,
  pixels: Pixels,
  createdAt: string,
): Readonly<Record<string, unknown>> | undefined {
  const record = {
    $type: image.$type,
    image: { ...file, ref: { ...file.ref } },
    aspectRatio: { width: pixels.width, height: pixels.height },
    createdAt,
  };
  return parseImageRecord(record).ok ? record : undefined;
}

/** The lexicon's largest file (sh.unset.embed.image `image.maxSize`). */
export const MAX_FILE_BYTES = 1_500_000;

/** A WebP file starts `RIFF`, four length bytes, `WEBP` (RFC 9649 section 2.4). */
const isWebp = (bytes: Uint8Array) =>
  bytes.length >= 12 &&
  new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" &&
  new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP";

/**
 * Whether `bytes`, read from a PDS, are the file the image record names and may be shown as a WebP: within the
 * lexicon's size, WebP by their own first bytes (the declared type may be wrong), and the very bytes the blob's CID
 * hashes, so they never change for that record version.
 */
/** Whether `bytes` are a WebP within `maxBytes` and the very file blob CID `cid` names. */
export async function isWebpFile(cid: string, bytes: Uint8Array, maxBytes: number): Promise<boolean> {
  return bytes.length <= maxBytes && isWebp(bytes) && bytesMatchCid(cid, bytes);
}

export async function isRecordFile(record: sh.unset.embed.image.Main, bytes: Uint8Array): Promise<boolean> {
  if (bytes.length > MAX_FILE_BYTES || !isWebp(bytes)) return false;
  return bytesMatchCid(blobCid(record.image), bytes);
}
