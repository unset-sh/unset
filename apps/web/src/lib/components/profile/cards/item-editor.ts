// What the editor gives a card body whose items it changes in place (links, contact buttons, skills, projects,
// pictures, and an article, whose one form is item 0): which item's form is open, how to change the card's content,
// and what the last save said about it. The page owns the drafts and the open form, so a right-click row and the save
// bar reach the same state as a click on the item.

import type { ItemContent } from "#lib/card-board/content.ts";
import type { Uploaded } from "#lib/image-library/upload.ts";

/** What a card body needs to edit its items, of a card whose content is `C`. */
export type ItemEditor<C extends ItemContent = ItemContent> = {
  /** The base of the ids the card's items take (`itemId`), so the page can hand focus to one. */
  id: string;
  /** The id of the card's cell, which takes focus when its last item goes. */
  cell: string;
  /** The card's content as it stands, which a change replaces whole. */
  content: C;
  /**
   * The card is selected: its items join the tab order and its add row shows. Unselected, the card's cell is one tab
   * stop, and an item still opens its form from a click or the cell's Enter.
   */
  active: boolean;
  /** The item whose form is open: its index, "add" for a new one, or null when none is. */
  open: number | "add" | null;
  onopen: (which: number | "add" | null) => void;
  /**
   * Takes the card's new content and says `message` ("Link removed"), that it is not saved yet. `undo` offers Undo for
   * the change (a removed item), which gives focus back to the element with that id; `focus` is the id that takes
   * focus once the right-click menu that made the change closes.
   */
  onchange: (content: C, change: { message: string; undo?: string; focus?: string }) => void;
  /** Where focus goes when an item's right-click menu closes (#lib/shell/context-menu.ts `closeFocus`). */
  closeFocus: () => string | null;
  /** Where focus goes when the card's form closes: its cell when a menu row opened the form, else null (its item). */
  formFocus: () => string | null;
  /** Why the last save did not write the card, and the field it named, while the card holds what that save sent. */
  problem: { reason: string; field?: string } | undefined;
  /** The room the window's sticky header and floating save bar take, in pixels, which an item's form keeps clear of. */
  padding: { top: number; bottom: number };
  /** Adds a picture (#lib/image-library/upload.ts): its draft, or why it was not added. */
  upload: (file: File) => Promise<Uploaded>;
  /**
   * The file a draft picture was added from, by its draft's id, while this page holds it: the page cannot draw the
   * picture (its CSP allows no blob: image), so it stands in as its name and size.
   */
  uploaded: (draft: string) => { readonly name: string; readonly size: number } | undefined;
};

/**
 * The role of an item's form. Bits UI 2.20.6's Popover.Content sets none (node_modules/bits-ui/dist/bits/popover/
 * popover.svelte.js), so item-popover.svelte sets it, with the form's name: a labelled dialog, which the editor's
 * selection also recognises as part of the card (the route's selection.ts).
 */
export const ITEM_FORM_ROLE = "dialog";

/** The id of an item's element, or of the add row's. */
export const itemId = (editor: Pick<ItemEditor, "id">, which: number | "add"): string => `${editor.id}-item-${which}`;

/**
 * The id of a pictures card's file field, which the card menu's "Add picture" clicks in its own select handler: a
 * browser opens a file chooser only from the member's own action (HTML's activation-gated `showPicker`/`click`), which
 * a later effect may no longer count as.
 */
export const pictureFileId = (editor: Pick<ItemEditor, "id">): string => `${itemId(editor, "add")}-file`;
