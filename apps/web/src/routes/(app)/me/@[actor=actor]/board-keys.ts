// The board's keyboard and pointer rules: a card's keys, the Delete and Undo shortcuts, selection, and inert links.
import { tick } from "svelte";
import { COLUMNS, type Move } from "#lib/card-board/layout.ts";
import { itemId } from "#lib/components/profile/cards/item-editor.ts";
import { cardName } from "#lib/components/profile/cards/registry.ts";
import type { PageProps } from "./$types";
import type { BoardDrag } from "./board-drag.svelte.ts";
import { type BoardState, cellId } from "./editor-board.svelte.ts";
import type { EditorDialogs } from "./editor-dialogs.svelte.ts";
import type { Draft } from "./drafts.ts";
import { keepsSelection } from "./selection.ts";

const ARROWS: Record<string, { across: number; down: number }> = {
  ArrowLeft: { across: -1, down: 0 },
  ArrowRight: { across: 1, down: 0 },
  ArrowUp: { across: 0, down: -1 },
  ArrowDown: { across: 0, down: 1 },
};
const STEPS: Record<string, Move> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
const SIZE_KEYS =
  "Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Enter Escape Delete Backspace Shift+F10";

/** The keys a card takes, as aria-keyshortcuts names them: on a tablet or a phone a card moves only up and down. */
export const keysOf = (columns: number) =>
  `Alt+ArrowUp Alt+ArrowDown${columns === COLUMNS ? " Alt+ArrowLeft Alt+ArrowRight" : ""} ${SIZE_KEYS}`;

/** Brings the card back into view once the page shows where the keyboard moved it. */
export const reveal = (draft: Draft, shownNow: Promise<void>) =>
  void shownNow.then(() => document.getElementById(cellId(draft))?.scrollIntoView({ block: "nearest" }));

export class BoardKeys {
  #view: () => Pick<PageProps, "data">;
  #board: BoardState;
  #drag: BoardDrag;
  #dialogs: EditorDialogs;

  constructor(view: () => Pick<PageProps, "data">, board: BoardState, drag: BoardDrag, dialogs: EditorDialogs) {
    this.#view = view;
    this.#board = board;
    this.#drag = drag;
    this.#dialogs = dialogs;
  }

  /** Ctrl+Z or Command+Z undoes the last change to the board, outside a field or the words, where it undoes typing. */
  undoShortcut = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
    if (
      !(event.ctrlKey || event.metaKey) ||
      event.key.toLowerCase() !== "z" ||
      this.#view().data.asPublic ||
      !this.#board.canUndo
    )
      return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select")))
      return;
    event.preventDefault();
    void this.#board.undo();
  };

  /**
   * Delete or Backspace (the Mac's Delete key) deletes the selected card, wherever focus sits on the board or the page,
   * unless it is in a field or the words' editor, where the key edits text. Undo in the save bar brings it back.
   */
  deleteShortcut = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    const board = this.#board;
    const target = event.target;
    if (
      this.#view().data.asPublic ||
      this.#drag.dragging !== null ||
      board.selected === null ||
      !(target instanceof HTMLElement)
    )
      return;
    if (target !== document.body && target.closest("[data-card-board]") === null) return;
    if (target.isContentEditable || target.matches("input, textarea, select")) return;
    const draft = board.documents.find((each) => each.id === board.selected);
    if (draft === undefined) return;
    event.preventDefault();
    const next = board.remove(draft);
    void tick().then(() => document.getElementById(next)?.focus());
  };

  /**
   * A key on a card's cell. Only the cell itself takes the board's keys, never a field or a button inside it, so
   * typing in the words is never a move; Escape inside the card comes back to the cell, and on the cell clears the
   * selection with focus staying.
   */
  keyOnCell = (event: KeyboardEvent & { currentTarget: HTMLElement }, draft: Draft, name: string, columns: number) => {
    const board = this.#board;
    // A drag owns the board until it ends; its own Escape cancels it.
    if (this.#drag.dragging !== null) return;
    const cell = event.currentTarget;
    if (event.key === "Escape") {
      if (event.target === cell) board.selected = null;
      // The words' editor takes Escape for itself (ProseMirror's selectParentNode), so it is the card's from there too.
      else if (!event.defaultPrevented || (event.target instanceof HTMLElement && event.target.isContentEditable)) {
        event.preventDefault();
        cell.focus();
      }
      return;
    }
    if (event.target !== cell || event.ctrlKey || event.metaKey) return;
    const arrow = ARROWS[event.key];
    const step = STEPS[event.key];
    if (arrow !== undefined && step !== undefined && event.altKey && !event.shiftKey) {
      event.preventDefault();
      if (columns < COLUMNS && arrow.across !== 0) {
        void board.announce("On a screen this narrow, cards move only up and down.");
      } else {
        const shownNow = board.move(draft, step);
        if (shownNow === null) void board.announce("Already at the edge.");
        else reveal(draft, shownNow);
      }
    } else if (arrow !== undefined && event.shiftKey && !event.altKey) {
      event.preventDefault();
      const shownNow =
        arrow.across !== 0
          ? board.move(draft, arrow.across > 0 ? "wider" : "narrower")
          : board.resizeRows(draft, arrow.down > 0 ? 1 : -1, name);
      if (shownNow === null) void board.announce(`${cardName(draft.card.kind)}: that is as far as it goes.`);
      else reveal(draft, shownNow);
    } else if ((event.key === "Delete" || event.key === "Backspace") && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      const next = board.remove(draft);
      void tick().then(() => document.getElementById(next)?.focus());
    } else if (event.key === "Enter" && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      // A text card's words, a code card's form, or the first of a card's items (its add row when it has none).
      if (draft.content === null) board.words[draft.id]?.focus();
      else if (draft.content.kind === "code") this.#dialogs.editCode(draft);
      else
        (
          document.getElementById(itemId({ id: cellId(draft) }, 0)) ??
          document.getElementById(itemId({ id: cellId(draft) }, "add"))
        )?.focus();
    }
  };

  // A press anywhere but the board, a menu, a dialog or the save bar lets go of the selected card.
  deselectOutside = (event: PointerEvent) => {
    if (this.#board.selected === null || !(event.target instanceof Element)) return;
    // A press on a card or the add tile keeps it; one in the gaps between cards or an empty cell lets go, as elsewhere.
    if (!keepsSelection(event.target)) this.#board.selected = null;
  };

  /**
   * Focus leaving the selected card for somewhere that does not keep it (Tab past the board) lets go too. Focus into
   * the card's own words or button stays inside the cell, and its menu is a menu. No `relatedTarget` is the window
   * losing focus or a press on nothing focusable, which the press above decides.
   */
  deselectOnLeave = (event: FocusEvent, draft: Draft) => {
    const to = event.relatedTarget;
    if (this.#board.selected !== draft.id || !(to instanceof Element) || keepsSelection(to)) return;
    this.#board.selected = null;
  };

  /**
   * While the member edits, a link in a text card goes nowhere: a click, a middle click or a drag of it would leave
   * the page or carry its address away mid-edit. The words' editor draws the links, so the board stops their events,
   * in the capture phase ahead of SvelteKit's link handling, rather than marking each one draggable="false". A links
   * card's links, a contact card's buttons, a projects card's projects and an article's title have no address while the
   * member edits (links-body.svelte, contact-body.svelte, projects-body.svelte, article-body.svelte), and every other card is inert (ProfileCard
   * `editing`), so their links take no events at all.
   */
  inertLink = (event: MouseEvent | DragEvent) => {
    if (this.#view().data.asPublic || !(event.target instanceof Element)) return;
    if (event.target.closest("[data-card-board] a[href]") !== null) event.preventDefault();
  };
}
