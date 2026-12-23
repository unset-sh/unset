// A page for followers, friends or the people chosen, read as the viewer from the owner's audience space
// (modules/page/audience-copies.ts publishes it there). The owner's space host admits the viewer or refuses them by its
// member list; unset only carries the viewer's own grant (space-reader.ts).
import { type Audience, AUDIENCE_SPACES } from "../../shared/records/audience.ts";
import { spaceOf } from "../../modules/graph/graph.ts";
import { type GonePictures, withoutPicturesIn } from "../../shared/documents/card-pictures.ts";
import type { Did } from "../../shared/identity/index.ts";
import { PAGE_COLLECTION, MAIN_PAGE } from "../../shared/documents/visibility.ts";
import {
  type CardRef,
  type PublicCard,
  publicPage,
  type PublicRecordRead,
} from "../../shared/documents/public-page.ts";
import type { SpaceReads } from "./space-reader.ts";

/**
 * `newReader` for each page read: a reader keeps the credential a space host gave it (space-reader.ts), and the host
 * checks its member list only when it gives one. So a page is read with one, and the next page asks the host again.
 */
export function createAudiencePages(newReader: () => Pick<SpaceReads, "read">) {
  return {
    async read(
      viewer: Did,
      owner: Did,
      audience: Audience,
      keep: (ref: CardRef) => boolean,
      gone?: GonePictures,
    ): Promise<
      | { readonly ok: true; readonly cards: readonly PublicCard[] }
      | { readonly ok: false; readonly reason: "forbidden" | "unavailable" }
    > {
      const reader = newReader();
      const space = spaceOf(owner, AUDIENCE_SPACES[audience]);
      const card = async (collection: string, rkey: string): Promise<PublicRecordRead> => {
        const found = await reader.read(viewer, space, owner, collection, rkey);
        if (found.ok) return { ok: true, value: found.value };
        return {
          ok: false,
          reason: found.reason === "not_found" ? "not_found" : found.reason === "forbidden" ? "failed" : "unavailable",
        };
      };
      // The page first: a viewer the space does not admit learns nothing more.
      const first = await reader.read(viewer, space, owner, PAGE_COLLECTION, MAIN_PAGE);
      if (!first.ok && first.reason === "forbidden") return { ok: false, reason: "forbidden" };
      if (!first.ok && first.reason === "unavailable") return { ok: false, reason: "unavailable" };
      const stored: PublicRecordRead = first.ok ? { ok: true, value: first.value } : { ok: false, reason: "not_found" };
      const read = (collection: string, rkey: string) =>
        collection === PAGE_COLLECTION ? Promise.resolve(stored) : card(collection, rkey);
      const page = await publicPage(owner, withoutPicturesIn(gone, read), keep);
      return page.ok ? { ok: true, cards: page.cards } : { ok: false, reason: "unavailable" };
    },
  };
}
