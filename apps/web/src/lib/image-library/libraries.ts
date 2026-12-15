// The picture libraries a card editor's chooser offers: the member's own pictures, and on a community tab that tab's
// pictures as well. The page's editor sets them for every chooser under it; with none set, the member's own.
import { resolve } from "$app/paths";
import { createContext } from "svelte";
import type { CommunityTab } from "#lib/community-tabs.ts";

export type PictureLibrary = {
  /** Where its list is read: JSON `{ did, pictures }`, each picture drawn through /images with that DID. */
  readonly list: string;
  readonly button: string;
  readonly title: string;
  readonly description: string;
  readonly empty: string;
  /** Its pictures are the member's own: a pick is a draft of its record. Otherwise the file is uploaded as a new one. */
  readonly own: boolean;
};

export const OWN_PICTURES: PictureLibrary = {
  list: resolve("/(app)/me/pictures/library"),
  button: "From your pictures",
  title: "Your pictures",
  description: "Choose one to use here. A private picture becomes visible to whoever can see this card.",
  empty: "No pictures yet. Add one from your device instead.",
  own: true,
};

/** A community tab's own pictures, for its admins (`actor` the community's handle or DID). */
export const tabPictures = (actor: string, tab: CommunityTab): PictureLibrary => ({
  list: `${resolve("/(app)/communities/[actor=actor]/pictures", { actor })}?tab=${tab}`,
  button: "From this page",
  title: "This page's pictures",
  description: "Choose one to use again on this page.",
  empty: "No pictures on this page yet.",
  own: false,
});

const [libraries, setLibraries, hasLibraries] = createContext<() => readonly PictureLibrary[]>();

/** The libraries the nearest editor offers, read as they are now; the member's own where no editor set any. */
export const pictureLibraries = (): (() => readonly PictureLibrary[]) =>
  hasLibraries() ? libraries() : () => [OWN_PICTURES];
export { setLibraries };
