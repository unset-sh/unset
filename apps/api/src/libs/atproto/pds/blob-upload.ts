// A picture draft's upload to the member's own PDS with com.atproto.repo.uploadBlob (the body is the bytes, `encoding`
// the content type), for a card or a chosen avatar. The egress guard carries uploadBlob under its upload policy
// (libs/egress/library-fetch.ts).
import { toJson } from "@unset-sh/lexicons";
import type { StoredBlob } from "../../../shared/records/profile.ts";
import type { Did } from "../../../shared/identity/index.ts";
import type { StoreFailure } from "../../../shared/store-failure.ts";
import { failureOf, operationContext, RECORD_OPERATION_MS } from "./record-store.ts";
import type { PdsCall } from "./repo-record.ts";

/**
 * The card picture port (shared/documents/card-repo.ts `uploadPicture`): one WebP a draft holds, to the member's own
 * PDS, under `blob:image/webp` (oauth/scopes.ts). A blob is addressed by its content, so sending the same bytes again
 * stores nothing new: a retry is safe.
 */
export function createWebpUpload(pdsCall: PdsCall, operationMs = RECORD_OPERATION_MS) {
  return async (
    did: Did,
    webp: Uint8Array,
  ): Promise<
    { readonly ok: true; readonly file: StoredBlob } | { readonly ok: false; readonly failure: StoreFailure }
  > => {
    const result = await pdsCall(
      operationContext(operationMs),
      did,
      async (_xrpc, client) => {
        const { body } = await client.uploadBlob(webp, { encoding: "image/webp" });
        return toJson(body.blob) as StoredBlob;
      },
      { idempotent: true },
    );
    return result.kind === "ok" ? { ok: true, file: result.value } : { ok: false, failure: failureOf(result) };
  };
}
