// Encrypted attachments (spec v1.18 "Sending encrypted attachments"): AES-256-CTR with a fresh key and IV per file, and
// the ciphertext's SHA-256, all inside the Megolm event's `file` block, so the server stores and serves only
// ciphertext. matrix-js-sdk 43.0.0 has no attachment encryption of its own (lib/@types/media.d.ts has only the
// EncryptedFile type); the Rust crypto it runs does: matrix-sdk-crypto-wasm 18.9.2's Attachment.encrypt and
// Attachment.decrypt, which checks the hash and refuses a mismatch (pkg/matrix_sdk_crypto_wasm.d.ts).
import { Attachment, EncryptedAttachment, initAsync } from "@matrix-org/matrix-sdk-crypto-wasm";
import { stripMetadata } from "@unset-sh/picture-metadata";
import type { EncryptedFile } from "matrix-js-sdk/lib/@types/media.js";
import { MsgType } from "matrix-js-sdk/lib/matrix.js";
import { ATTACHMENT_MAX, INLINE_TYPES } from "../core/conversations.ts";

/** What the event's `file` block holds besides its url. */
export type FileKeys = Omit<EncryptedFile, "url">;

/** `bytes` encrypted for one upload: the ciphertext and the keys that open it. */
export async function encryptFile(bytes: Uint8Array): Promise<{ data: Uint8Array<ArrayBuffer>; keys: FileKeys }> {
  // The SDK has loaded the module already in the page; here it is a no-op, and it loads it for a test.
  await initAsync();
  const encrypted = Attachment.encrypt(bytes);
  const keys = JSON.parse(encrypted.mediaEncryptionInfo ?? "null") as FileKeys | null;
  if (keys === null) throw new Error("no media encryption info");
  return { data: new Uint8Array(encrypted.encryptedData), keys };
}

/** The plaintext of `data`; throws when the keys do not open it or its SHA-256 is not the event's. */
export async function decryptFile(data: Uint8Array, file: EncryptedFile): Promise<Uint8Array<ArrayBuffer>> {
  await initAsync();
  const { v, key, iv, hashes } = file;
  return new Uint8Array(Attachment.decrypt(new EncryptedAttachment(data, JSON.stringify({ v, key, iv, hashes }))));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The `file` block of an encrypted m.image or m.file message, or null: a message whose file is not encrypted (a bare
 * `url`, which the homeserver could read or swap) is never shown.
 */
export function fileOf(content: Record<string, unknown>): EncryptedFile | null {
  const { file, url } = content;
  if (url !== undefined || !isRecord(file) || !isRecord(file.key) || !isRecord(file.hashes)) return null;
  const { key, hashes } = file;
  const fields = [file.url, file.iv, file.v, hashes.sha256, key.k, key.alg, key.kty];
  if (!fields.every((field) => typeof field === "string") || !String(file.url).startsWith("mxc://")) return null;
  return file as unknown as EncryptedFile;
}

/** An inline picture's type from the event, or null for a download. */
export function inlineType(content: Record<string, unknown>): string | null {
  const mimetype = isRecord(content.info) ? content.info.mimetype : undefined;
  return content.msgtype === "m.image" && typeof mimetype === "string" && INLINE_TYPES.includes(mimetype)
    ? mimetype
    : null;
}

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
/** ISO-BMFF brands (ISO/IEC 14496-12 `ftyp`), the major one first: HEIF (ISO/IEC 23008-12), AVIF, MP4, QuickTime. */
const BRANDS: readonly [RegExp, string][] = [
  [/^avi[fs]$/, "image/avif"],
  [/^(he[ivx][cmsx]|hev[cmsx]|mif1|msf1)$/, "image/heic"],
  [/^qt {2}$/, "video/quicktime"],
  [/^(isom|iso[2-9]|mp4[12]|avc1|M4[AV] |dash|3g[p2].)$/, "video/mp4"],
];

/**
 * A file's type from its first bytes: the four inline pictures, and the formats that carry camera metadata
 * (HEIC/HEIF, TIFF, GIF, MP4, QuickTime); null for anything else.
 */
export function sniffType(bytes: Uint8Array): string | null {
  const head = ascii(bytes, 0, 12);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("II*\0") || head.startsWith("MM\0*")) return "image/tiff";
  if (head.slice(4, 8) !== "ftyp") return null;
  const size = Math.min(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0), bytes.byteLength);
  const brands = [ascii(bytes, 8, 12)];
  for (let at = 16; at + 4 <= size; at += 4) brands.push(ascii(bytes, at, at + 4));
  // An AVIF often names mif1 first or among its brands; one that names avif is a picture we strip.
  if (brands.some((brand) => /^avi[fs]$/.test(brand))) return "image/avif";
  for (const brand of brands) {
    const found = BRANDS.find(([pattern]) => pattern.test(brand));
    if (found !== undefined) return found[1];
  }
  return null;
}

/** Formats that carry where a photo or video was taken and that nothing here strips yet. */
const LOCATION_TYPES = ["image/heic", "image/tiff", "image/gif", "video/mp4", "video/quicktime"];

/**
 * The bytes to send: a JPEG, PNG, WebP or AVIF without its metadata as an m.image; any other file as it is, as an
 * m.file. A picture that cannot be stripped is refused, never sent with its GPS position, and so is a HEIC, TIFF, GIF
 * or video, which packages/picture-metadata does not strip.
 */
export function prepare(
  bytes: Uint8Array,
):
  | { ok: true; bytes: Uint8Array; msgtype: MsgType.Image | MsgType.File; mimetype: string }
  | { ok: false; reason: "too_large" | "picture_refused" | "location_risk" } {
  if (bytes.byteLength > ATTACHMENT_MAX) return { ok: false, reason: "too_large" };
  let stripped: ReturnType<typeof stripMetadata>;
  try {
    stripped = stripMetadata(bytes);
  } catch {
    return { ok: false, reason: "picture_refused" };
  }
  if (stripped.ok) return { ok: true, bytes: stripped.bytes, msgtype: MsgType.Image, mimetype: stripped.type };
  if (stripped.reason !== "unsupported") return { ok: false, reason: "picture_refused" };
  if (LOCATION_TYPES.includes(sniffType(bytes) ?? "")) return { ok: false, reason: "location_risk" };
  return { ok: true, bytes, msgtype: MsgType.File, mimetype: "application/octet-stream" };
}
