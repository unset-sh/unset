// A library image is one sh.unset.embed.image record holding one processed file; each use may put a crop window on it.
// The lexicon cannot say that a window fits the image and keeps its aspect; acceptedCrop (shared with web through
// @unset-sh/lexicons/crop) does, and readers show the full frame for a failing window.
import { blobCid, bytesMatchCid, fromJson, sh } from "@unset-sh/lexicons";

const defs = sh.unset.embed.defs;
const image = sh.unset.embed.image;

/** A crop window: the five lexicon fields and nothing else. */
export type Crop = Readonly<Omit<sh.unset.embed.defs.Crop, "$type">>;
/** The stored file's exact size, from the image record's aspectRatio. */
export type Pixels = { readonly width: number; readonly height: number };

/** Whether a window fits the image and keeps its aspect to within a pixel (packages/lexicons src/crop.ts). */
export { acceptedCrop } from "@unset-sh/lexicons/crop";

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

/** A new library image for an uploaded file: the record's JSON, or undefined when it breaks the lexicon. */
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

/** Whether `bytes` are a WebP within `maxBytes` and the very file blob CID `cid` names. */
export async function isWebpFile(cid: string, bytes: Uint8Array, maxBytes: number): Promise<boolean> {
  return bytes.length <= maxBytes && isWebp(bytes) && bytesMatchCid(cid, bytes);
}

export async function isRecordFile(record: sh.unset.embed.image.Main, bytes: Uint8Array): Promise<boolean> {
  if (bytes.length > MAX_FILE_BYTES || !isWebp(bytes)) return false;
  return bytesMatchCid(blobCid(record.image), bytes);
}

/** The converted file and its pixel size, as the worker answers. */
export type ConvertedImage = { readonly webp: Uint8Array; readonly width: number; readonly height: number };
