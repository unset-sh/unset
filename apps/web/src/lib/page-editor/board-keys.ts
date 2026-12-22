// The board's keyboard and pointer rules: a card's keys, the Delete and Undo shortcuts, selection, and inert links.
import { tick } from "svelte";
import { COLUMNS, type Move } from "#lib/card-board/layout.ts";
import { itemId } from "#lib/components/cards/item-editor.ts";
import { cardName } from "#lib/components/cards/registry.ts";
import type { EditorView } from "./view.ts";
import type { BoardDrag } from "./board-drag.svelte.ts";
import { type BoardState, cellId } from "./board-state.svelte.ts";
import type { EditorDialogs } from "./editor-dialogs.svelte.ts";
import type { Draft } from "./drafts.ts";
import { keepsSelection } from "./selection.ts";

const ARROWS: Record<string, { across: number; down: number }> = {
  ArrowLeft: { across: -1, down: 0 },
  ArrowRight: { across: 1, down: 0 },
  ArrowUp: { across: 0, down: -1 },
  ArrowDown: { across: 0, down: 1 },
};
const STEPS: Record<string, Move> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "earlier", ArrowDown: "later" };
const SIZE_KEYS =
  "Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Enter Escape Delete Backspace Shift+F10";

/** The keys a card takes, as aria-keyshortcuts names them: on a tablet or a phone a card moves only earlier and later. */
export const keysOf = (columns: number) =>
  `Alt+ArrowUp Alt+ArrowDown${columns === COLUMNS ? " Alt+ArrowLeft Alt+ArrowRight" : ""} ${SIZE_KEYS}`;

/** Brings the card back into view once the page shows where the keyboard moved it. */
export const reveal = (draft: Draft, shownNow: Promise<void>) =>
  void shownNow.then(() => document.getElementById(cellId(draft))?.scrollIntoView({ block: "nearest" }));

export class BoardKeys {
  #view: () => Pick<EditorView, "data">;
  #board: BoardState;
  #drag: BoardDrag;
  #dialogs: EditorDialogs;

  constructor(view: () => Pick<EditorView, "data">, board: BoardState, drag: BoardDrag, dialogs: EditorDialogs) {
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
   * Delete or Backspace deletes the selected card, except in a field or the words' editor, where the key edits text.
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
   * A key on a card's cell. Only the cell itself takes the board's keys; Escape inside the card returns to the cell.
   */
  keyOnCell = (event: KeyboardEvent & { currentTarget: HTMLElement }, draft: Draft, name: string, columns: number) => {
    const board = this.#board;
    // A drag owns the board until it ends.
    if (this.#drag.dragging !== null) return;
    const cell = event.currentTarget;
    if (event.key === "Escape") {
      if (event.target === cell) board.selected = null;
      // ProseMirror takes Escape for itself (selectParentNode), so from there it is the card's too.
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
        void board.announce("On a screen this narrow, cards move only earlier or later.");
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
      // A text card's words, a code card's form, or the first item (its add row when there is none).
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
    // A press on a card or the add tile keeps it; one in the gaps or an empty cell lets go.
    if (!keepsSelection(event.target)) this.#board.selected = null;
  };

  /**
   * Focus leaving the selected card for somewhere that does not keep it lets go too; no `relatedTarget` is left to
   * the press.
   */
  deselectOnLeave = (event: FocusEvent, draft: Draft) => {
    const to = event.relatedTarget;
    if (this.#board.selected !== draft.id || !(to instanceof Element) || keepsSelection(to)) return;
    this.#board.selected = null;
  };

  /**
   * While editing, a link in a text card goes nowhere. The words' editor draws the links, so the board stops their
   * events in the capture phase, ahead of SvelteKit's link handling. Other cards' links are inert already.
   */
  inertLink = (event: MouseEvent | DragEvent) => {
    if (this.#view().data.asPublic || !(event.target instanceof Element)) return;
    if (event.target.closest("[data-card-board] a[href]") !== null) event.preventDefault();
  };
}
