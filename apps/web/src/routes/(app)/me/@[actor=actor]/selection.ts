// Where a press or focus keeps the editor's selected card. A card's item forms (item-popover.svelte) are dialogs
// portaled outside the card, so the card stays selected while one is open; an add form's trigger shows only while its
// card is selected, and closing the selection would close the form.
import { ITEM_FORM_ROLE } from "#lib/components/profile/cards/item-editor.ts";

/** A card, the add tile, a menu, a dialog (an item's form among them) or the save bar. */
export const KEEPS_SELECTION = [
  "[data-board-cell]",
  "[data-board-add]",
  '[role="menu"]',
  `[role="${ITEM_FORM_ROLE}"]`,
  '[role="alertdialog"]',
  "#save-bar",
].join(", ");

/** Whether a press on `target`, or focus moving to it, keeps the selected card selected. */
export const keepsSelection = (target: Pick<Element, "closest">): boolean => target.closest(KEEPS_SELECTION) !== null;
