// The profile domain's upload port (modules/profile/generated-avatar.ts `AvatarPorts.upload`): the generated avatar's
// four PNGs to the member's own PDS, each with com.atproto.repo.uploadBlob (the body is the bytes, `encoding` the
// content type). The four share one session restore and one deadline, and stop at
// the first failure: a grant without `blob:image/png` (oauth/scopes.ts) answers scope_missing on the first. The egress
// guard carries uploadBlob under its upload policy (libs/egress/library-fetch.ts).
import type { Client } from "@atproto/lex-client";
import { toJson } from "@unset-sh/lexicons";
import type { StoredBlob } from "../../../shared/records/profile.ts";
import type { AvatarPorts } from "../../../modules/profile/generated-avatar.ts";
import type { Did } from "../../../shared/identity/index.ts";
import type { StoreFailure } from "../../../shared/store-failure.ts";
import { failureOf, operationContext, RECORD_OPERATION_MS } from "./record-store.ts";
import type { PdsCall } from "./repo-record.ts";

/** How long the four uploads may take together. */
const AVATAR_UPLOAD_MS = RECORD_OPERATION_MS;

type Uploaded =
  { readonly ok: true; readonly blob: StoredBlob } | { readonly ok: false; readonly failure: StoreFailure };

/** Stores `bytes` and gives the blob's JSON form; the domain validates it against the lexicon. */
async function uploadBlob(client: Client, bytes: Uint8Array, encoding: "image/webp" | "image/png") {
  const { body } = await client.uploadBlob(bytes, { encoding });
  return toJson(body.blob) as StoredBlob;
}

/**
 * The card picture port (shared/documents/card-repo.ts `uploadPicture`): one WebP a draft holds, to the member's own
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
      (_xrpc, client) => uploadBlob(client, webp, "image/webp"),
      { idempotent: true },
    );
    return result.kind === "ok" ? { ok: true, file: result.value } : { ok: false, failure: failureOf(result) };
  };
}

export function createPictureUpload(pdsCall: PdsCall, operationMs = AVATAR_UPLOAD_MS): AvatarPorts["upload"] {
  return async (did, pictures) => {
    const ctx = operationContext(operationMs);
    const upload = async (png: Uint8Array): Promise<Uploaded> => {
      // A blob is addressed by its content, so sending the same bytes again stores nothing new: a retry is safe.
      const result = await pdsCall(ctx, did, (_xrpc, client) => uploadBlob(client, png, "image/png"), {
        idempotent: true,
      });
      return result.kind === "ok" ? { ok: true, blob: result.value } : { ok: false, failure: failureOf(result) };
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
