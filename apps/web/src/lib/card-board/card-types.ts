// How large each kind of card may be on the board, whether it stretches into a hole on a tablet or a phone, and the
// surfaces it offers (the design review's interactive mockup, RULES and FLEX, Alex 2026-12-01). An app rule, not the
// record's: the lexicon sets no limit, so another app may size cards its own way, and a stored size outside these
// limits is clamped when it is read, never refused. Sizes are in board cells: `w` columns of the desktop's five, `h`
// square rows.

import type { Surface } from "#lib/card-surface.ts";

/** A card's size on the desktop board. */
export type CardSize = { readonly w: number; readonly h: number };

/**
 * One kind of card's limits: the smallest and largest size it takes, the size a new one starts at, whether it may
 * grow into empty cells beside or below it when the board packs for a tablet or a phone (its content reflows), and
 * the surfaces its menu offers. A card that fills its frame (pictures, code) has nothing to fill behind, so it offers
 * only outlined and plain, and draws a stored `filled` as outlined (the record-format review, #312).
 */
export type CardRules = {
  readonly min: CardSize;
  readonly max: CardSize;
  readonly initial: CardSize;
  readonly stretches: boolean;
  readonly surfaces: readonly Surface[];
};

const cells = (w: number, h: number): CardSize => ({ w, h });
const ANY_SURFACE: readonly Surface[] = ["filled", "outlined", "plain"];
const FULL_BLEED: readonly Surface[] = ["outlined", "plain"];

/** Every kind of card the board will hold. Only text cards exist in the app so far. */
export const CARD_TYPES = {
  text: { min: cells(2, 2), max: cells(5, 4), initial: cells(2, 2), stretches: false, surfaces: ANY_SURFACE },
  pictures: { min: cells(1, 1), max: cells(5, 3), initial: cells(2, 1), stretches: true, surfaces: FULL_BLEED },
  links: { min: cells(1, 1), max: cells(2, 4), initial: cells(1, 2), stretches: true, surfaces: ANY_SURFACE },
  contact: { min: cells(1, 1), max: cells(3, 1), initial: cells(2, 1), stretches: true, surfaces: ANY_SURFACE },
  code: { min: cells(2, 1), max: cells(5, 3), initial: cells(2, 1), stretches: false, surfaces: FULL_BLEED },
  projects: { min: cells(1, 1), max: cells(5, 1), initial: cells(3, 1), stretches: false, surfaces: ANY_SURFACE },
  skills: { min: cells(1, 1), max: cells(3, 2), initial: cells(2, 1), stretches: true, surfaces: ANY_SURFACE },
  article: { min: cells(2, 1), max: cells(4, 3), initial: cells(3, 1), stretches: false, surfaces: ANY_SURFACE },
} as const satisfies Record<string, CardRules>;

/** The most rows any kind of card covers: a stored height past it is clamped, and a form refuses one. */
export const MAX_SPAN = Math.max(...Object.values(CARD_TYPES).map((rules) => rules.max.h));

const within = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** `size` inside `rules`' limits and no wider than `columns`. */
export function clampedSize(size: CardSize, rules: CardRules, columns: number): CardSize {
  const widest = Math.min(rules.max.w, columns);
  return { w: within(size.w, Math.min(rules.min.w, widest), widest), h: within(size.h, rules.min.h, rules.max.h) };
}
