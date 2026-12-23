// A member's new picture becomes a draft: the image worker converts it to WebP (apps/image-worker), the known-abuse
// screen matches the converted file last (safety.ts), and the draft is kept for a day until a save publishes it to
// their PDS. Metadata stripping and the fail-closed picture checks are in docs/domains.md.
import type { ConvertedImage } from "../../shared/records/image.ts";
import { stripMetadata } from "@unset-sh/picture-metadata";
import type { Did } from "../../shared/identity/index.ts";
import type { Pdq, PictureScreen, UploadContext } from "./safety.ts";

/** sh.unset.embed.image `image.maxSize`: no draft is ever larger. */
export const MAX_WEBP_BYTES = 1_500_000;

/** A draft's identity in an image use: a random id, never derived from the member or the bytes. */
export type DraftId = string;
export type Draft = { readonly id: DraftId; readonly width: number; readonly height: number };
/** Why the worker refused a picture: the worker's own codes (apps/image-worker/src/convert.ts `ConvertCode`). */
export type PictureCode = "unsupported" | "animated" | "too_large" | "unreadable" | "too_detailed";
/**
 * Why an upload did not become a draft: the picture's refusal, `refused` (a check or the screen matched it, told apart
 * nowhere the member sees), `uploads_off` (no check or screen mounted), `too_many` (daily drafts used up), `busy` (worker
 * full), `no_session` (the member signed out or left meanwhile) or `unavailable`.
 */
export type UploadCode = PictureCode | "refused" | "uploads_off" | "too_many" | "busy" | "no_session" | "unavailable";

/**
 * Whether the member is still signed in where they sent the picture, asked right before its draft is kept: a conversion
 * takes long enough to sign out everywhere or delete the account. Throws when that cannot be read.
 */
export type StillSignedIn = () => Promise<boolean>;

export type ImageConverter = (
  bytes: Uint8Array,
) => Promise<
  | { readonly ok: true; readonly image: ConvertedImage; readonly pdqs: readonly Pdq[] }
  | { readonly ok: false; readonly code: PictureCode | "busy" | "unavailable" }
>;

/** The same for another server's avatar, which may answer `busy` sooner: `source` is the account whose avatar it is. */
export type AvatarConverter = (bytes: Uint8Array, source: string) => ReturnType<ImageConverter>;

export type DraftStore = {
  /**
   * Keeps the file for a day under a new id; `too_many` past the member's daily count, `no_session` when
   * `stillSignedIn`, asked right before the file is stored, says no. Throws when unreachable.
   */
  put(
    did: Did,
    image: ConvertedImage,
    stillSignedIn: StillSignedIn,
  ): Promise<
    { readonly ok: true; readonly id: DraftId } | { readonly ok: false; readonly code: "too_many" | "no_session" }
  >;
  /** The member's own draft, or undefined when it expired, never existed or is someone else's. */
  take(did: Did, id: DraftId): Promise<ConvertedImage | undefined>;
};

/**
 * The moderation port: whether this account's picture may be added or served. `record` is the AT URI of a served
 * picture's record. `unavailable` and a throw both refuse.
 */
export type PictureCheck = (
  did: Did,
  bytes: Uint8Array,
  record?: string,
) => Promise<"clear" | "refused" | "unavailable">;

/**
 * Whether every account here is a test account: the local machine, `.test` hosts, or a stack configured so
 * (`PICTURE_CHECK=skip`).
 */
export function uploadsAllowed(webOrigin: string, testStack = false): boolean {
  if (!URL.canParse(webOrigin)) return false;
  const { protocol, hostname, origin } = new URL(webOrigin);
  if (origin !== webOrigin) return false;
  if (testStack) return true;
  if (hostname === "localhost" || hostname === "127.0.0.1") return protocol === "http:" || protocol === "https:";
  return hostname.endsWith(".test") && (protocol === "http:" || protocol === "https:");
}

/** Reads no moderation labels, so it is mounted only on test origins; the known-abuse screen still runs there. */
export const skipCheckForTestAccounts: PictureCheck = () => Promise.resolve("clear");

function bare(file: Uint8Array): boolean {
  const stripped = stripMetadata(file);
  return stripped.ok && stripped.type === "image/webp" && Buffer.from(stripped.bytes).equals(file);
}

type Uploaded = { readonly ok: true; readonly draft: Draft } | { readonly ok: false; readonly code: UploadCode };

export function createImageUploads(deps: {
  readonly check: PictureCheck | undefined;
  readonly convert: ImageConverter | undefined;
  readonly screen: PictureScreen | undefined;
  readonly drafts: DraftStore | undefined;
}) {
  const { check, convert, screen, drafts } = deps;
  const open = check !== undefined && convert !== undefined && screen !== undefined && drafts !== undefined;

  /**
   * The screen's verdict on `image`, then the draft, if the member is still there: nothing is kept before the screen
   * clears it, and a listed picture is reported whoever has left.
   */
  async function keep(
    did: Did,
    image: ConvertedImage,
    pdqs: readonly Pdq[],
    context: UploadContext,
    stillSignedIn: StillSignedIn,
  ): Promise<Uploaded> {
    if (screen === undefined || drafts === undefined) return { ok: false, code: "uploads_off" };
    const screened = await screen({ did, image, pdqs, context }).catch(() => "unavailable" as const);
    if (screened !== "clear") return { ok: false, code: screened };
    try {
      const kept = await drafts.put(did, image, stillSignedIn);
      if (!kept.ok) return kept;
      return { ok: true, draft: { id: kept.id, width: image.width, height: image.height } };
    } catch {
      return { ok: false, code: "unavailable" };
    }
  }

  async function upload(
    did: Did,
    bytes: Uint8Array,
    context: UploadContext,
    stillSignedIn: StillSignedIn,
  ): Promise<Uploaded> {
    if (!open || check === undefined || convert === undefined) return { ok: false, code: "uploads_off" };
    const stripped = stripMetadata(bytes);
    if (!stripped.ok) return { ok: false, code: stripped.reason };
    const checked = await check(did, stripped.bytes).catch(() => "unavailable" as const);
    if (checked !== "clear") return { ok: false, code: checked };
    const converted = await convert(stripped.bytes).catch(() => ({ ok: false, code: "unavailable" }) as const);
    if (!converted.ok) return converted;
    return keep(did, converted.image, converted.pdqs, context, stillSignedIn);
  }

  return {
    /** Whether this process takes uploads at all: checked before the body is read. */
    open,
    /**
     * The member's draft for a save to publish: undefined when expired, someone else's or uploads are off;
     * `unavailable` when the store did not answer.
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
     * A draft of a picture already in the member's library: the stored WebP, rechecked and screened, and kept as is
     * when it has no metadata, so the PDS gets the same blob; the worker's conversion only gives its hash. Other files
     * are converted as an upload is.
     */
    async reuse(
      did: Did,
      image: ConvertedImage,
      context: UploadContext,
      stillSignedIn: StillSignedIn,
    ): Promise<Uploaded> {
      if (!open || check === undefined || convert === undefined) return { ok: false, code: "uploads_off" };
      if (!bare(image.webp)) return upload(did, image.webp, context, stillSignedIn);
      const checked = await check(did, image.webp).catch(() => "unavailable" as const);
      if (checked !== "clear") return { ok: false, code: checked };
      const converted = await convert(image.webp).catch(() => ({ ok: false, code: "unavailable" }) as const);
      if (!converted.ok) return converted;
      return keep(did, image, converted.pdqs, context, stillSignedIn);
    },
    upload,
  };
}
export type ImageUploads = ReturnType<typeof createImageUploads>;
