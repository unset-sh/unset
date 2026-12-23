// A picture sent to the group host as the group, for a record of the group's to hold: a tab's picture (tab-store.ts) or
// the community's avatar (membership.ts).
import type { StoredFile } from "../../../shared/records/image.ts";
import type { OAuthSession } from "@atproto/oauth-client";

const isStoredFile = (blob: unknown): blob is StoredFile => {
  const file = blob as Partial<StoredFile> | null;
  return (
    typeof file === "object" &&
    file !== null &&
    file.$type === "blob" &&
    typeof file.ref?.$link === "string" &&
    typeof file.mimeType === "string" &&
    typeof file.size === "number"
  );
};

/**
 * A WebP file sent to the host as the group (com.atproto.repo.uploadBlob); a record must still hold it, or the host
 * sweeps it within a day. `image_limit`: the host's own limits, 1,000 uploads a day for a group (limits.rs BLOBS) and
 * its BLOB_UPLOAD_LIMIT.
 */
export async function uploadAsGroup(
  session: Pick<OAuthSession, "fetchHandler">,
  webp: Uint8Array,
): Promise<
  | { readonly ok: true; readonly file: StoredFile }
  | { readonly ok: false; readonly code: "image_limit" }
  | { readonly ok: false; readonly failure: "pds_unreachable" | "failed" }
> {
  try {
    const response = await session.fetchHandler("/xrpc/com.atproto.repo.uploadBlob", {
      method: "POST",
      headers: { "content-type": "image/webp" },
      body: webp,
    });
    const answer = (await response.json().catch(() => ({}))) as { blob?: unknown; error?: unknown };
    if (response.ok && isStoredFile(answer.blob)) return { ok: true, file: answer.blob };
    if (response.status === 429 || answer.error === "BlobTooLarge") return { ok: false, code: "image_limit" };
    return { ok: false, failure: response.status >= 500 ? "pds_unreachable" : "failed" };
  } catch {
    return { ok: false, failure: "pds_unreachable" };
  }
}
