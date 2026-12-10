// What one page's editor may do: where it saves, whose pictures its cards draw, which kinds it adds, and whether cards
// have their own audience, take pictures, or the page has a preview as an audience.
import { KIND_ORDER } from "#lib/components/cards/registry.ts";
import type { Kind } from "./editor-board.svelte.ts";

export type EditorTarget = {
  /** The save action the editor's form posts to: the page's own `?/save`, with any query the page keeps. */
  readonly action: string;
  /** The DID whose library pictures a card draws (library-image.ts). */
  readonly owner: string;
  /** The kinds the add dialog offers, in the registry's order. */
  readonly kinds: readonly Kind[];
  /** Each card can have its own audience, set from its menu. */
  readonly cardPrivacy: boolean;
  /** Cards take pictures: a project's picture field, and picture kinds when `kinds` lists them. */
  readonly pictures: boolean;
  /** The page previews itself as an audience (?view=public). */
  readonly viewAs: boolean;
};

/** The member's own page: every kind, per-card audiences, pictures and the preview. */
export const profileTarget = (owner: string): EditorTarget => ({
  action: "?/save",
  owner,
  kinds: KIND_ORDER,
  cardPrivacy: true,
  pictures: true,
  viewAs: true,
});

/**
 * A community tab, saved as the group: its tab is the audience, so cards have none of their own, and pictures wait for
 * the group's own picture uploads.
 */
export const communityTarget = (owner: string, action: string): EditorTarget => ({
  action,
  owner,
  kinds: KIND_ORDER.filter((kind) => kind !== "pictures"),
  cardPrivacy: false,
  pictures: false,
  viewAs: false,
});
