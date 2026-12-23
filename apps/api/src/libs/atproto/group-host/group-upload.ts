// A picture sent to the group host as the group, for a record of the group's to hold: a tab's picture (tab-store.ts) or
// the community's avatar (membership.ts).
import { toJson } from "@unset-sh/lexicons";
import type { Did } from "../../../shared/identity/index.ts";
import type { StoredFile } from "../../../shared/records/image.ts";
import { refusalOf } from "../pds/pds-errors.ts";
import { memberClient, type MemberSession } from "../pds/repo-client.ts";

/**
 * A WebP file sent to the host as the group (com.atproto.repo.uploadBlob); a record must still hold it, or the host
 * sweeps it within a day. `image_limit`: the host's own limits, 1,000 uploads a day for a group (limits.rs BLOBS) and
 * its BLOB_UPLOAD_LIMIT.
 */
export async function uploadAsGroup(
  session: MemberSession,
  group: Did,
  webp: Uint8Array,
): Promise<
  | { readonly ok: true; readonly file: StoredFile }
  | { readonly ok: false; readonly code: "image_limit" }
  | { readonly ok: false; readonly failure: "pds_unreachable" | "failed" }
> {
  try {
    const { body } = await memberClient(session, group).uploadBlob(webp, { encoding: "image/webp" });
    return { ok: true, file: toJson(body.blob) as StoredFile };
  } catch (error) {
    const { status = 502, name } = refusalOf(error);
    if (status === 429 || name === "BlobTooLarge") return { ok: false, code: "image_limit" };
    return { ok: false, failure: status >= 500 ? "pds_unreachable" : "failed" };
  }
}
