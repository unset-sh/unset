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

/**
 * The bytes to send: a JPEG, PNG, WebP or AVIF without its metadata as an m.image; any other file as it is, as an
 * m.file. A picture that cannot be stripped is refused, never sent with its GPS position.
 */
export function prepare(
  bytes: Uint8Array,
):
  | { ok: true; bytes: Uint8Array; msgtype: MsgType.Image | MsgType.File; mimetype: string }
  | { ok: false; reason: "too_large" | "picture_refused" } {
  if (bytes.byteLength > ATTACHMENT_MAX) return { ok: false, reason: "too_large" };
  const stripped = stripMetadata(bytes);
  if (stripped.ok) return { ok: true, bytes: stripped.bytes, msgtype: MsgType.Image, mimetype: stripped.type };
  if (stripped.reason !== "unsupported") return { ok: false, reason: "picture_refused" };
  return { ok: true, bytes, msgtype: MsgType.File, mimetype: "application/octet-stream" };
}
