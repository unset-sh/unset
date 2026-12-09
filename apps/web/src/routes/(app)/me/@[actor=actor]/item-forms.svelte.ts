// The forms inside cards: which item's form is open, picture uploads, and what a card body needs to edit its items.
import { tick } from "svelte";
import { SvelteSet } from "svelte/reactivity";
import { resolve } from "$app/paths";
import type { ItemContent } from "#lib/card-board/content.ts";
import {
  LibraryFile,
  reusePicture,
  type Uploaded,
  type UploadedFile,
  uploadPicture,
} from "#lib/image-library/upload.ts";
import type { ItemEditor } from "#lib/components/profile/cards/item-editor.ts";
import { cardName } from "#lib/components/profile/cards/registry.ts";
import { type BoardState, cellId } from "./editor-board.svelte.ts";
import { type Draft, draftsAfterDelete, unfinished } from "./drafts.ts";

export class ItemForms {
  /** The item whose form is open, in the card with that draft id: its index, or "add" for a new one. */
  openItem = $state<{ id: string; which: number | "add" } | null>(null);
  /** Where the sticky header ends in the window, measured when an item's form opens, which keeps clear of it. */
  headerBottom = $state(0);
  /** The room an item's form keeps clear of: the header at the top, the save bar and its gap at the bottom. */
  itemPadding = $derived.by(() => ({ top: this.headerBottom, bottom: this.#barRoom() }));
  /**
   * The files pictures were added from since the page opened, by draft id: what a draft picture shows in their place.
   * A draft lasts a day on backend, so a page reloaded after that shows the picture by its description only.
   */
  uploads = $state<Record<string, UploadedFile>>({});
  /** The cards a picture is being added to: their menu's Add picture row waits, as their Add picture tile does. */
  addingTo = new SvelteSet<string>();

  /**
   * The cell that takes focus when the open form closes, because a menu row opened it: Bits would hand focus back to
   * that row, which is gone by then. Null when the item itself opened it, which takes focus back.
   */
  #focusAfterForm: string | null = null;
  #board: BoardState;
  #barRoom: () => number;

  /** `barRoom` is the height the save bar takes at the window's bottom, 0 while it is not shown. */
  constructor(board: BoardState, barRoom: () => number) {
    this.#board = board;
    this.#barRoom = barRoom;
  }

  /**
   * Opens the form of the card's item `which`, or closes the card's form (null); the card stays selected. A form a menu
   * row opens (`fromMenu`) gives focus to the card's cell when it closes, as the code form does.
   */
  openForm = (draft: Draft, which: number | "add" | null, fromMenu = false) => {
    if (which === null) {
      if (this.openItem?.id === draft.id) this.openItem = null;
      if (unfinished(draft)) this.#dropUnfinished(draft);
      return;
    }
    this.headerBottom = document.querySelector("[data-shell-header]")?.getBoundingClientRect().bottom ?? 0;
    this.#board.selected = draft.id;
    this.openItem = { id: draft.id, which };
    this.#focusAfterForm = fromMenu ? cellId(draft) : null;
  };

  /**
   * Takes away a new article card whose form closed without an address and a title, which it cannot be saved without.
   * Focus goes to the add tile that made it.
   */
  #dropUnfinished = (draft: Draft) => {
    const board = this.#board;
    this.#focusAfterForm = "add-card";
    // On the next tick, once Bits has closed the form: taking the card away while its popover was still closing left
    // the board's placed cards stale, so the next card added did not show (seen in Chromium on the built page).
    void tick().then(() => {
      board.documents = draftsAfterDelete(board.documents, draft.id) ?? board.documents;
      if (board.selected === draft.id) board.selected = null;
    });
    void board.announce(`${cardName(draft.card.kind)} not added.`);
  };

  takeFocusAfterForm = (): string | null => {
    const next = this.#focusAfterForm;
    this.#focusAfterForm = null;
    return next;
  };

  /**
   * Sends a picture for card `id` to web's own POST /me/images (upload.ts), never to backend, and keeps what it was
   * added from.
   */
  addPicture = async (id: string, file: File): Promise<Uploaded> => {
    this.addingTo.add(id);
    try {
      // A picture from the member's pictures is drafted from its own record, not uploaded again.
      const answer =
        file instanceof LibraryFile
          ? await reusePicture(file, resolve("/(app)/me/pictures/library"))
          : await uploadPicture(file, resolve("/(app)/me/images"));
      if (answer.ok) {
        const { file, name, size, width, height } = answer;
        this.uploads[answer.draft] = { file, name, size, width, height };
      }
      return answer;
    } finally {
      this.addingTo.delete(id);
    }
  };

  /** What a card's body needs to edit its items in place (links, buttons, skills, projects, pictures, an article). */
  itemEditor = <C extends ItemContent>(draft: Draft, content: C): ItemEditor<C> => {
    const board = this.#board;
    const problem = board.problemOf(draft);
    return {
      id: cellId(draft),
      cell: cellId(draft),
      content,
      active: board.selected === draft.id,
      open: this.openItem?.id === draft.id ? this.openItem.which : null,
      onopen: (which) => this.openForm(draft, which),
      onchange: (next, change) => board.changeContent(draft, next, change),
      closeFocus: board.takeFocusAfterMenu,
      formFocus: this.takeFocusAfterForm,
      problem:
        problem === undefined
          ? undefined
          : { reason: problem.reason, ...(problem.field === undefined ? {} : { field: problem.field }) },
      padding: this.itemPadding,
      upload: (file) => this.addPicture(draft.id, file),
      uploaded: (id) => this.uploads[id],
    };
  };
}
