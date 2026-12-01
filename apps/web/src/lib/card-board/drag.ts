// The arithmetic of dragging a card on the board with a pointer: when a press becomes a drag, and how many cells a
// drag has crossed. The sizes come from the board as the browser lays it out (its width, columns and gaps, which are
// brand's), so nothing here knows a pixel size of its own.

import type { Corner, Move } from "./layout.ts";

/** What a drag has done so far: whole cells from where it started, right and down positive. */
export type Gesture =
  | { readonly kind: "move"; readonly across: number; readonly down: number }
  | { readonly kind: "resize"; readonly corner: Corner; readonly across: number; readonly down: number };

/** How far, in CSS pixels, a press travels before it is a drag rather than a click. */
export const THRESHOLD = 4;

/** Whether a press that has travelled `dx` across and `dy` down is a drag. */
export const pastThreshold = (dx: number, dy: number): boolean => Math.hypot(dx, dy) >= THRESHOLD;

/**
 * From one column's start to the next (`x`) and one row's to the next (`y`), on a board `width` wide with `columns`
 * columns and the gaps between them. Rows are square, as tall as a column is wide.
 */
export function cellPitch(width: number, columns: number, columnGap: number, rowGap: number): { x: number; y: number } {
  const cell = (width - (columns - 1) * columnGap) / columns;
  return { x: cell + columnGap, y: cell + rowGap };
}

/** The whole cells a drag of `delta` pixels has crossed, either way: half a cell or more counts as one. */
export const snapped = (delta: number, pitch: number): number =>
  Math.sign(delta) * Math.round(Math.abs(delta) / pitch) || 0;

/** The single moves that take a card `across` columns (negative is left) and `down` rows (negative is up). */
export function stepsFor(across: number, down: number): Move[] {
  return [
    ...Array<Move>(Math.abs(across)).fill(across < 0 ? "left" : "right"),
    ...Array<Move>(Math.abs(down)).fill(down < 0 ? "up" : "down"),
  ];
}
