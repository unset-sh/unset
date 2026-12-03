// Deleting a member's chat files for real: the homeserver's record and local copy, and the object in the media bucket.
// The homeserver lists the uploads (each its key), the bucket's objects go, then the homeserver's records: a failure
// at any step leaves the records, so the next try lists the same files again and finishes.
import type { ChatServer, Localpart, MediaId } from "./account.ts";

/** The media bucket, with a key that only deletes: true once every key is gone (one already gone counts). */
export type MediaBucket = { delete(keys: readonly string[]): Promise<boolean> };

export type MediaDeletion = "deleted" | "not_yours" | "unavailable";
/** Deletes one upload of the member, or all of them; "not_yours" for another member's upload. */
export type DeleteChatMedia = (localpart: Localpart, media: "all" | MediaId) => Promise<MediaDeletion>;

/** Batches of the module's BATCH (100) a run deletes before it stops and answers unavailable, for a retry to go on. */
const MAX_BATCHES = 1_000;

export function createDeleteChatMedia(
  server: Pick<ChatServer, "listMedia" | "forgetMedia">,
  bucket: MediaBucket,
): DeleteChatMedia {
  return async (localpart, media) => {
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const listed = await server.listMedia(localpart, media === "all" ? "all" : [media]);
      if (listed === null) return "unavailable";
      if (listed === "not_yours") return "not_yours";
      if (listed.length === 0) return "deleted";
      if (!(await bucket.delete(listed.map((upload) => upload.key)))) return "unavailable";
      if (
        !(await server.forgetMedia(
          localpart,
          listed.map((upload) => upload.mediaId),
        ))
      )
        return "unavailable";
      if (media !== "all") return "deleted";
    }
    return "unavailable";
  };
}
