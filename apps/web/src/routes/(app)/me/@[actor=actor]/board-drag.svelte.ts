// A pointer drag of a card: the board as the drag would leave it, and what the end of it keeps.
import { tick } from "svelte";
import type { Gesture } from "#lib/card-board/drag.ts";
import { COLUMNS, sameLayout } from "#lib/card-board/layout.ts";
import { type BoardState, cellId } from "./editor-board.svelte.ts";
import { type Draft, draftsAfterDrag, draftsAfterResize } from "./drafts.ts";

export class BoardDrag {
  /** The card a pointer is dragging. */
  dragging = $state<string | null>(null);
  /** The drafts as they stood when the drag began, to go back to on Escape. */
  #before: { drafts: Draft[]; latest: Draft[]; kind: Gesture["kind"] } | null = null;
  #board: BoardState;

  constructor(board: BoardState) {
    this.#board = board;
  }

  start = (draft: Draft, kind: Gesture["kind"]) => {
    const drafts = $state.snapshot(this.#board.documents);
    this.#before = { drafts, latest: drafts, kind };
    this.dragging = draft.id;
  };

  /**
   * The board as the drag would leave it, drawn while it goes on. A move on a tablet or a phone goes only up and down,
   * and a resize there changes the dragged axis of the desktop size, from its bottom end corner.
   */
  preview = (draft: Draft, gesture: Gesture, columns: number) => {
    const before = this.#before;
    if (before === null) return;
    const board = this.#board;
    const start = before.drafts;
    const wide = columns === COLUMNS;
    let next: Draft[] | null;
    if (gesture.kind === "move") {
      next = draftsAfterDrag(start, draft.id, wide ? gesture.across : 0, gesture.down);
    } else {
      const wider = gesture.corner.endsWith("w") ? -gesture.across : gesture.across;
      const taller = gesture.corner.startsWith("n") ? -gesture.down : gesture.down;
      next = draftsAfterResize(start, draft.id, wide ? gesture.corner : "se", wider, taller);
    }
    const shownNext = next ?? start.map((each) => ({ ...each }));
    before.latest = shownNext;
    if (gesture.kind === "move") void board.relayout(() => (board.documents = shownNext));
    else board.documents = shownNext;
  };

  end = async (draft: Draft, kept: boolean, name: string) => {
    const board = this.#board;
    const before = this.#before;
    this.#before = null;
    this.dragging = null;
    if (before === null) return;
    const what = before.kind === "move" ? "Move" : "Resize";
    // The last preview may still be waiting in its transition, so what the drag leaves is the last one asked for.
    const result = before.latest;
    if (!kept) {
      void board.announce(`${what} cancelled.`);
      await board.relayout(() => (board.documents = before.drafts.map((each) => ({ ...each }))));
    } else {
      const was = before.drafts.find((each) => each.id === draft.id)?.layout ?? null;
      const now = result.find((each) => each.id === draft.id)?.layout ?? null;
      if (!sameLayout(was, now))
        board.offerUndo(before.kind === "move" ? "Card moved" : `${name} resized`, result, draft, before.drafts);
      void board.announce(
        sameLayout(was, now)
          ? `${name} stayed where it was.`
          : `Card ${before.kind === "move" ? "moved" : "resized"}, ${board.whereIs(draft.id, result)}. Not saved yet.`,
      );
      await tick();
    }
    document.getElementById(cellId(draft))?.focus({ preventScroll: true });
  };
}
