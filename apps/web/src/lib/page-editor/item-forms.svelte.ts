// The forms inside cards: which item's form is open, picture uploads, and what a card body needs to edit its items.
import { naming } from "#lib/shell/opened-for.ts";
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
import type { ItemEditor } from "#lib/components/cards/item-editor.ts";
import { cardName } from "#lib/components/cards/registry.ts";
import { type BoardState, cellId } from "./board-state.svelte.ts";
import { type Draft, draftsAfterDelete, unfinished } from "./drafts.ts";

export class ItemForms {
  /** The item whose form is open, in the card with that draft id: its index, or "add" for a new one. */
  openItem = $state<{ id: string; which: number | "add" } | null>(null);
  /** Where the sticky header ends in the window, measured when an item's form opens. */
  headerBottom = $state(0);
  /** How far the phone's bottom bar reaches up from the window's bottom, measured with the header; 0 where it is hidden. */
  phoneBarRoom = $state(0);
  /** The room an item's form keeps clear of: the header at the top, the save bar or the phone's bottom bar at the bottom. */
  itemPadding = $derived.by(() => ({ top: this.headerBottom, bottom: Math.max(this.#barRoom(), this.phoneBarRoom) }));
  /**
   * The files pictures were added from since the page opened, by draft id; a reload after the draft's day shows only
   * the description.
   */
  uploads = $state<Record<string, UploadedFile>>({});
  /** The cards a picture is being added to, whose Add picture row and tile wait. */
  addingTo = new SvelteSet<string>();

  /**
   * The cell that takes focus when a form a menu row opened closes, since that row is gone; null when the item opened
   * it.
   */
  #focusAfterForm: string | null = null;
  #board: BoardState;
  #barRoom: () => number;
  #member: string | null;

  /** `barRoom` is the height the save bar takes at the window's bottom, 0 while it is not shown; `member` is whom the editor was opened by. */
  constructor(board: BoardState, barRoom: () => number, member: string | null) {
    this.#board = board;
    this.#barRoom = barRoom;
    this.#member = member;
  }

  /** Opens the form of the card's item `which`, or closes the card's form (null); the card stays selected. */
  openForm = (draft: Draft, which: number | "add" | null, fromMenu = false) => {
    if (which === null) {
      if (this.openItem?.id === draft.id) this.openItem = null;
      if (unfinished(draft)) this.#dropUnfinished(draft);
      return;
    }
    this.headerBottom = document.querySelector("[data-shell-header]")?.getBoundingClientRect().bottom ?? 0;
    const phoneBar = document.querySelector("[data-bottom-bar]");
    this.phoneBarRoom =
      phoneBar === null || phoneBar.getClientRects().length === 0
        ? 0
        : Math.max(0, window.innerHeight - phoneBar.getBoundingClientRect().top);
    this.#board.selected = draft.id;
    this.openItem = { id: draft.id, which };
    this.#focusAfterForm = fromMenu ? cellId(draft) : null;
  };

  /** Takes away a new article card whose form closed without an address and a title; focus goes to the add tile. */
  #dropUnfinished = (draft: Draft) => {
    const board = this.#board;
    this.#focusAfterForm = "add-card";
    // After Bits has closed the form: removing the card mid-close left the placed cards stale in Chromium.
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

  /** Sends a picture for card `id` to web's own POST /me/images (upload.ts) and keeps what it was added from. */
  addPicture = async (id: string, file: File): Promise<Uploaded> => {
    this.addingTo.add(id);
    try {
      // A library picture is drafted from its own record, not uploaded again.
      const answer =
        file instanceof LibraryFile
          ? await reusePicture(file, naming(resolve("/(app)/me/pictures/library"), this.#member))
          : await uploadPicture(file, naming(resolve("/(app)/me/images"), this.#member));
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
      restored: board.restored,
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
