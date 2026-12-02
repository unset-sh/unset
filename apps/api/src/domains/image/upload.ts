// A member's new picture becomes a draft: the image worker turns it into the WebP a library image holds
// (apps/image-worker), and the draft keeps that file for a day, owned by the member, until a save publishes it to
// their PDS (sh.unset.embed.image) or it expires. Nothing reaches the PDS here: a blob no record uses is never removed
// by the PDS (old ADR 0070, "Upload to the PDS at upload time"), so an abandoned upload must stay on our side.
//
// Uploads run with no inspection (moderation, fingerprints) mounted, which Alex allows only where every account is a
// test account (old ADR 0070 point 7): the closed list of web origins below. Any other origin refuses before the
// picture is read, fails closed when unsure, and the list never grows by configuration.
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
 * Why an upload did not become a draft: the picture's own refusal, or `uploads_off` (this origin may not upload),
 * `too_many` (the member's daily drafts are used up), `busy` (the worker is full; try again) or `unavailable` (the
 * worker or the draft store did not answer).
 */
export type UploadCode = PictureCode | "uploads_off" | "too_many" | "busy" | "unavailable";

export type ImageConverter = (
  bytes: Uint8Array,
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

/** Origins whose accounts are all test accounts: the local machine, `.test` hosts, and staging. */
export function uploadsAllowed(webOrigin: string): boolean {
  if (!URL.canParse(webOrigin)) return false;
  const { protocol, hostname, origin } = new URL(webOrigin);
  if (origin !== webOrigin) return false;
  if (origin === "https://staging.unset.sh") return true;
  if (hostname === "localhost" || hostname === "127.0.0.1") return protocol === "http:" || protocol === "https:";
  return hostname.endsWith(".test") && (protocol === "http:" || protocol === "https:");
}

export function createImageUploads(deps: {
  readonly webOrigin: string;
  readonly convert: ImageConverter | undefined;
  readonly drafts: DraftStore | undefined;
}) {
  const { convert, drafts } = deps;
  const open = uploadsAllowed(deps.webOrigin) && convert !== undefined && drafts !== undefined;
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
    async upload(
      did: Did,
      bytes: Uint8Array,
    ): Promise<{ readonly ok: true; readonly draft: Draft } | { readonly ok: false; readonly code: UploadCode }> {
      if (!open || convert === undefined || drafts === undefined) return { ok: false, code: "uploads_off" };
      const converted = await convert(bytes);
      if (!converted.ok) return converted;
      try {
        const kept = await drafts.put(did, converted.image);
        if (!kept.ok) return { ok: false, code: "too_many" };
        const { width, height } = converted.image;
        return { ok: true, draft: { id: kept.id, width, height } };
      } catch {
        return { ok: false, code: "unavailable" };
      }
    },
  };
}
export type ImageUploads = ReturnType<typeof createImageUploads>;
