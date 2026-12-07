// A member's new picture becomes a draft: the image worker turns it into the WebP a library image holds
// (apps/image-worker), and the draft keeps that file for a day, owned by the member, until a save publishes it to
// their PDS (sh.unset.embed.image) or it expires. Nothing reaches the PDS here: a blob no record uses is never removed
// by the PDS, so an abandoned upload must stay on our side.
//
// The device strips a picture's metadata before sending it (@unset-sh/picture-metadata); the same strip runs here again
// in memory, so neither the check nor the worker ever sees a file that still carries it, and only the converted WebP is
// kept. A file that cannot be stripped is refused with the code the device would have given.
//
// Every picture passes a check (`PictureCheck`: our Ozone's labels, adapters/ozone) before the worker sees it. The check
// fails closed: no check mounted means no uploads, and a check that throws or cannot answer refuses. Without Ozone
// configured, the only check is `skipCheckForTestAccounts`, mounted only on the closed list of web origins whose
// accounts are all test accounts; that list never grows by configuration.
import { stripMetadata } from "@unset-sh/picture-metadata";
import type { Did } from "../identity/index.ts";

/** sh.unset.embed.image `image.maxSize`: no draft is ever larger. */
export const MAX_WEBP_BYTES = 1_500_000;

/** A draft's identity in an image use: a random id, never derived from the member or the bytes. */
export type DraftId = string;
export type Draft = { readonly id: DraftId; readonly width: number; readonly height: number };
/** The converted file and its pixel size, as the worker answers. */
export type ConvertedImage = { readonly webp: Uint8Array; readonly width: number; readonly height: number };

/** Why the worker refused a picture: the worker's own codes (apps/image-worker/src/convert.ts `ConvertCode`). */
export type PictureCode = "unsupported" | "animated" | "too_large" | "unreadable" | "too_detailed";
/**
 * Why an upload did not become a draft: the picture's own refusal, `refused` (the check matched it), `uploads_off`
 * (no check is mounted here),
 * `too_many` (the member's daily drafts are used up), `busy` (the worker is full; try again) or `unavailable` (the
 * worker or the draft store did not answer).
 */
export type UploadCode = PictureCode | "refused" | "uploads_off" | "too_many" | "busy" | "unavailable";

export type ImageConverter = (
  bytes: Uint8Array,
  /** Shrinks the picture to fit this many pixels on its longest side; absent keeps the library's 2560. */
  longestSide?: number,
) => Promise<
  | { readonly ok: true; readonly image: ConvertedImage }
  | { readonly ok: false; readonly code: PictureCode | "busy" | "unavailable" }
>;

export type DraftStore = {
  /** Keeps the file for a day under a new id; `too_many` past the member's daily count. Throws when unreachable. */
  put(did: Did, image: ConvertedImage): Promise<{ readonly ok: true; readonly id: DraftId } | { readonly ok: false }>;
  /** The member's own draft, or undefined when it expired, never existed or is someone else's. */
  take(did: Did, id: DraftId): Promise<ConvertedImage | undefined>;
};

/**
 * The moderation port: whether this account's picture may be added or served. `record` is the AT URI of the record
 * that holds a served picture (none for a new upload). `unavailable` and a throw both refuse.
 */
export type PictureCheck = (
  did: Did,
  bytes: Uint8Array,
  record?: string,
) => Promise<"clear" | "refused" | "unavailable">;

/**
 * Whether every account here is a test account: the local machine, `.test` hosts, or a stack whose config says so
 * (`PICTURE_CHECK=skip`, staging).
 */
export function uploadsAllowed(webOrigin: string, testStack = false): boolean {
  if (!URL.canParse(webOrigin)) return false;
  const { protocol, hostname, origin } = new URL(webOrigin);
  if (origin !== webOrigin) return false;
  if (testStack) return true;
  if (hostname === "localhost" || hostname === "127.0.0.1") return protocol === "http:" || protocol === "https:";
  return hostname.endsWith(".test") && (protocol === "http:" || protocol === "https:");
}

// shortcut: inspects nothing, so it is mounted only on test origins; replace with the chosen provider before real members upload.
export const skipCheckForTestAccounts: PictureCheck = () => Promise.resolve("clear");

function bare(file: Uint8Array): boolean {
  const stripped = stripMetadata(file);
  return stripped.ok && stripped.type === "image/webp" && Buffer.from(stripped.bytes).equals(file);
}

export function createImageUploads(deps: {
  readonly check: PictureCheck | undefined;
  readonly convert: ImageConverter | undefined;
  readonly drafts: DraftStore | undefined;
}) {
  const { check, convert, drafts } = deps;
  const open = check !== undefined && convert !== undefined && drafts !== undefined;
  async function upload(
    did: Did,
    bytes: Uint8Array,
  ): Promise<{ readonly ok: true; readonly draft: Draft } | { readonly ok: false; readonly code: UploadCode }> {
    if (!open || check === undefined || convert === undefined || drafts === undefined) {
      return { ok: false, code: "uploads_off" };
    }
    const stripped = stripMetadata(bytes);
    if (!stripped.ok) return { ok: false, code: stripped.reason };
    const checked = await check(did, stripped.bytes).catch(() => "unavailable" as const);
    if (checked !== "clear") return { ok: false, code: checked };
    const converted = await convert(stripped.bytes).catch(() => ({ ok: false, code: "unavailable" }) as const);
    if (!converted.ok) return converted;
    try {
      const kept = await drafts.put(did, converted.image);
      if (!kept.ok) return { ok: false, code: "too_many" };
      const { width, height } = converted.image;
      return { ok: true, draft: { id: kept.id, width, height } };
    } catch {
      return { ok: false, code: "unavailable" };
    }
  }

  return {
    /** Whether this process takes uploads at all: checked before the body is read. */
    open,
    /**
     * The member's draft for a save to publish: undefined when it expired, is someone else's, or uploads are off here;
     * `unavailable` when the draft store did not answer.
     */
    async draft(did: Did, id: DraftId): Promise<ConvertedImage | undefined | "unavailable"> {
      if (!open || drafts === undefined) return undefined;
      try {
        return await drafts.take(did, id);
      } catch {
        return "unavailable";
      }
    },
    /**
     * A draft of a picture already in the member's library: the stored WebP, checked again, and kept as it is when it
     * carries no metadata, so a save that publishes it stores the very same file (and the PDS the same blob). A file
     * another app wrote, with metadata or in another format, is converted as an upload is.
     */
    async reuse(
      did: Did,
      image: ConvertedImage,
    ): Promise<{ readonly ok: true; readonly draft: Draft } | { readonly ok: false; readonly code: UploadCode }> {
      if (!open || check === undefined || drafts === undefined) return { ok: false, code: "uploads_off" };
      if (!bare(image.webp)) return upload(did, image.webp);
      const checked = await check(did, image.webp).catch(() => "unavailable" as const);
      if (checked !== "clear") return { ok: false, code: checked };
      try {
        const kept = await drafts.put(did, image);
        if (!kept.ok) return { ok: false, code: "too_many" };
        return { ok: true, draft: { id: kept.id, width: image.width, height: image.height } };
      } catch {
        return { ok: false, code: "unavailable" };
      }
    },
    upload,
  };
}
export type ImageUploads = ReturnType<typeof createImageUploads>;
