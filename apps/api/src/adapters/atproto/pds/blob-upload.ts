// The profile domain's upload port (domains/profile/generated-avatar.ts `AvatarPorts.upload`): the generated avatar's
// four PNGs to the member's own PDS, each with com.atproto.repo.uploadBlob (@atproto/api 0.32.7: the body is the bytes,
// `encoding` the content type, and the answer's `blob` a BlobRef). The four share one session restore and one
// deadline, and stop at the first failure: a grant without `blob:image/png` (oauth/scopes.ts) answers scope_missing on
// the first. The egress guard carries uploadBlob under its upload policy (adapters/egress/library-fetch.ts).
import type { BlobRef } from "@atproto/api";
import type { AvatarPorts, StoredBlob } from "../../../domains/profile/generated-avatar.ts";
import type { Did } from "../../../domains/identity/index.ts";
import type { StoreFailure } from "../../../domains/profile/store.ts";
import { failureOf, operationContext, RECORD_OPERATION_MS } from "./record-store.ts";
import type { PdsCall } from "./repo-record.ts";

/** How long the four uploads may take together. */
const AVATAR_UPLOAD_MS = RECORD_OPERATION_MS;

type Uploaded =
  { readonly ok: true; readonly blob: StoredBlob } | { readonly ok: false; readonly failure: StoreFailure };

/** The blob's JSON form (https://atproto.com/specs/data-model, "blob"); the domain validates it against the lexicon. */
const stored = (blob: BlobRef): StoredBlob => ({
  $type: "blob",
  ref: { $link: blob.ref.toString() },
  mimeType: blob.mimeType,
  size: blob.size,
});

/**
 * The card picture port (domains/profile/card-repo.ts `uploadPicture`): one WebP a draft holds, to the member's own
 * PDS, under `blob:image/webp` (oauth/scopes.ts). Its own deadline, as one avatar upload has.
 */
export function createWebpUpload(pdsCall: PdsCall, operationMs = AVATAR_UPLOAD_MS) {
  return async (
    did: Did,
    webp: Uint8Array,
  ): Promise<
    { readonly ok: true; readonly file: StoredBlob } | { readonly ok: false; readonly failure: StoreFailure }
  > => {
    const result = await pdsCall(
      operationContext(operationMs),
      did,
      async (agent) => (await agent.com.atproto.repo.uploadBlob(webp, { encoding: "image/webp" })).data.blob,
      { idempotent: true },
    );
    return result.kind === "ok" ? { ok: true, file: stored(result.value) } : { ok: false, failure: failureOf(result) };
  };
}

export function createPictureUpload(pdsCall: PdsCall, operationMs = AVATAR_UPLOAD_MS): AvatarPorts["upload"] {
  return async (did, pictures) => {
    const ctx = operationContext(operationMs);
    const upload = async (png: Uint8Array): Promise<Uploaded> => {
      // A blob is addressed by its content, so sending the same bytes again stores nothing new: a retry is safe.
      const result = await pdsCall(
        ctx,
        did,
        async (agent) => (await agent.com.atproto.repo.uploadBlob(png, { encoding: "image/png" })).data.blob,
        { idempotent: true },
      );
      return result.kind === "ok"
        ? { ok: true, blob: stored(result.value) }
        : { ok: false, failure: failureOf(result) };
    };
    const circleDark = await upload(pictures.circleDark);
    if (!circleDark.ok) return circleDark;
    const circleLight = await upload(pictures.circleLight);
    if (!circleLight.ok) return circleLight;
    const squareDark = await upload(pictures.squareDark);
    if (!squareDark.ok) return squareDark;
    const squareLight = await upload(pictures.squareLight);
    if (!squareLight.ok) return squareLight;
    return {
      ok: true,
      blobs: {
        circleDark: circleDark.blob,
        circleLight: circleLight.blob,
        squareDark: squareDark.blob,
        squareLight: squareLight.blob,
      },
    };
  };
}
