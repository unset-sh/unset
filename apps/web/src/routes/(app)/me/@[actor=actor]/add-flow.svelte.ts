// Adding a card: the add dialog, the new card's first focus, and the keys and palette entry that open the dialog.
import { tick } from "svelte";
import { prefersReducedMotion } from "svelte/motion";
import { CARD_TYPES } from "@unset-sh/card-grid";
import { cardName } from "#lib/components/profile/cards/registry.ts";
import { offerPageAction } from "#lib/shell/commands.ts";
import { goPending, singleKeysOn } from "#lib/shell/shortcuts.ts";
import type { PageProps } from "./$types";
import type { BoardDrag } from "./board-drag.svelte.ts";
import { type BoardState, cellId, type Kind } from "./editor-board.svelte.ts";
import type { EditorDialogs } from "./editor-dialogs.svelte.ts";
import type { Draft } from "./drafts.ts";
import type { ItemForms } from "./item-forms.svelte.ts";

export class AddFlow {
  /** The add dialog is open: from the add tile, N on the board, or the palette's "Add a card". */
  adding = $state(false);
  /** The card just added: brand rises it in once (data-new), unless motion is unwelcome. */
  fresh = $state<string | null>(null);
  /** A new text card whose editor is still loading: it takes focus as soon as it exists. */
  wordsToFocus = $state<string | null>(null);
  /** The card the add dialog added, which takes focus once the dialog closes. */
  #addedNow: Draft | null = null;

  #view: () => Pick<PageProps, "data">;
  #board: BoardState;
  #drag: BoardDrag;
  #forms: ItemForms;
  #dialogs: EditorDialogs;

  constructor(
    view: () => Pick<PageProps, "data">,
    board: BoardState,
    drag: BoardDrag,
    forms: ItemForms,
    dialogs: EditorDialogs,
  ) {
    this.#view = view;
    this.#board = board;
    this.#drag = drag;
    this.#forms = forms;
    this.#dialogs = dialogs;

    $effect(() => {
      if (this.wordsToFocus === null || !board.words[this.wordsToFocus]) return;
      board.words[this.wordsToFocus]?.focus();
      this.wordsToFocus = null;
    });

    // The palette offers "Add a card" while the editor is open.
    $effect(() => {
      const { data } = view();
      if (data.asPublic || data.profile === null) return;
      return offerPageAction({
        id: "add-card",
        group: "do",
        label: "Add a card",
        icon: "add",
        keywords: ["new card"],
        run: () => (this.adding = true),
      });
    });
  }

  /**
   * Adds an empty card of `type` after the others, at its kind's starting size, selected, and closes the dialog, which
   * hands it focus (focusAdded).
   */
  addCard = (type: Kind) => {
    const board = this.#board;
    // A save drops an empty new text card, which would leave a gap where it stood, so the card added takes its place.
    if (type !== "text")
      board.documents = board.documents.filter(
        (card) => card.rkey !== "" || card.text.trim() !== "" || card.card.kind !== "text",
      );
    const draft = board.added(board.documents, type);
    board.documents.push(draft);
    board.selected = draft.id;
    this.fresh = prefersReducedMotion.current ? null : draft.id;
    this.#addedNow = draft;
    this.adding = false;
    const { w, h } = CARD_TYPES[type].initial;
    void board.announce(`${cardName(type)}, ${w} wide, ${h} tall added. Not saved yet.`);
  };

  /**
   * Once the add dialog closes on a new card, the card (selected by addCard, so its handles and add row show) scrolls
   * to the middle of the window once the page shows it, smoothly unless motion is unwelcome, and its first useful
   * control takes focus: the words of a text card, the add row of a card of items, the code form of a code card, the
   * form of an article card, which needs an address and a title before it can be saved, and otherwise the card. Bits UI's own return of focus to
   * the dialog's opener is held back, so it cannot land after the card's form opens; it does so only when the dialog
   * closed without a card.
   */
  focusAdded = async (event: Event) => {
    const draft = this.#addedNow;
    this.#addedNow = null;
    if (draft === null) return;
    event.preventDefault();
    await tick();
    const cell = document.getElementById(cellId(draft));
    if (cell === null) return;
    cell.focus({ preventScroll: true });
    cell.scrollIntoView({ block: "center", behavior: prefersReducedMotion.current ? "instant" : "smooth" });
    const kind = draft.card.kind;
    if (kind === "text") this.wordsToFocus = draft.id;
    else if (kind === "code") this.#dialogs.editCode(draft);
    else if (kind === "article" || kind === "embed") this.#forms.openForm(draft, 0, true);
    else if (kind === "links" || kind === "contact" || kind === "skills" || kind === "projects") {
      document.getElementById(`${cellId(draft)}-item-add`)?.focus({ preventScroll: true });
    }
  };

  /**
   * N opens the add dialog while focus is on the page or the board, outside a field, the words or a dialog. Ctrl+N and
   * Command+N stay the browser's.
   */
  shortcut = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.key.toLowerCase() !== "n") return;
    const target = event.target;
    if (
      this.#view().data.asPublic ||
      this.#drag.dragging !== null ||
      !(target instanceof HTMLElement) ||
      !singleKeysOn()
    )
      return;
    if (goPending()) return;
    if (target !== document.body && target.closest("[data-card-board]") === null) return;
    if (target.isContentEditable || target.matches("input, textarea, select")) return;
    event.preventDefault();
    this.adding = true;
  };
}
