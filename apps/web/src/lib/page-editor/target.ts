// What one page's editor may do: where it saves, whose pictures its cards draw, which kinds it adds, and whether cards
// have their own audience or the page has a preview as an audience.
import { KIND_ORDER } from "#lib/components/cards/registry.ts";
import { OWN_PICTURES, type PictureLibrary, tabPictures } from "#lib/image-library/libraries.ts";
import type { CommunityTab } from "#lib/community-tabs.ts";
import type { Kind } from "./board-state.svelte.ts";

/** The part of a page's address an editor reads. */
export type Address = { readonly pathname: string; readonly searchParams: Pick<URLSearchParams, "get" | "has"> };

export type EditorTarget = {
  /** The save action the editor's form posts to: the page's own `?/save`, with any query the page keeps. */
  readonly action: string;
  /**
   * The member editing, read with the page. An editor names the one it opened with in all it sends, for as long as it
   * stays: a later read of the page may be another member's, who signed in in another tab.
   */
  readonly member: string | null;
  /** The DID whose library pictures a card draws (library-image.ts). */
  readonly owner: string;
  /** The kinds the add dialog offers, in the registry's order. */
  readonly kinds: readonly Kind[];
  /** Each card can have its own audience, set from its menu. */
  readonly cardPrivacy: boolean;
  /** The page previews itself as an audience (?view=public). */
  readonly viewAs: boolean;
  /** The pictures a card's chooser offers. */
  readonly libraries: readonly PictureLibrary[];
  /** Whether a visit from one address of the page to another keeps this editor and its drafts on screen. */
  readonly keepsEditor: (from: Address, to: Address) => boolean;
};

/** The member's own page: every kind, per-card audiences and the preview. */
export const profileTarget = (owner: string): EditorTarget => ({
  action: "?/save",
  member: owner,
  owner,
  kinds: KIND_ORDER,
  cardPrivacy: true,
  viewAs: true,
  libraries: [OWN_PICTURES],
  keepsEditor: () => true,
});

/**
 * A community tab, saved as the group: its tab is the audience, so cards have none of their own. Its chooser offers the
 * admin's own pictures and the tab's.
 */
export const communityTarget = (
  owner: string,
  member: string | null,
  action: string,
  actor: string,
  tab: CommunityTab,
): EditorTarget => ({
  action,
  member,
  owner,
  kinds: KIND_ORDER,
  cardPrivacy: false,
  viewAs: false,
  libraries: [OWN_PICTURES, tabPictures(actor, tab)],
  keepsEditor: (from, to) =>
    to.pathname === from.pathname &&
    to.searchParams.has("edit") &&
    to.searchParams.get("tab") === from.searchParams.get("tab"),
});
