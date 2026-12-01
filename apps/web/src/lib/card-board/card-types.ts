// How large each kind of card may be on the board, and whether it stretches into a hole on a tablet or a phone (the
// design review's interactive mockup, RULES and FLEX, Alex 2026-12-01). An app rule, not the record's: the lexicon sets
// no limit, so another app may size cards its own way, and a stored size outside these limits is clamped when it is
// read, never refused. Sizes are in board cells: `w` columns of the desktop's five, `h` square rows.

/** A card's size on the desktop board. */
export type CardSize = { readonly w: number; readonly h: number };

/**
 * One kind of card's limits: the smallest and largest size it takes, the size a new one starts at, and whether it may
 * grow into empty cells beside or below it when the board packs for a tablet or a phone (its content reflows).
 */
export type CardRules = {
  readonly min: CardSize;
  readonly max: CardSize;
  readonly initial: CardSize;
  readonly stretches: boolean;
};

const cells = (w: number, h: number): CardSize => ({ w, h });

/** Every kind of card the board will hold. Only text cards exist in the app so far. */
export const CARD_TYPES = {
  text: { min: cells(2, 2), max: cells(5, 4), initial: cells(2, 2), stretches: false },
  pictures: { min: cells(1, 1), max: cells(5, 3), initial: cells(2, 1), stretches: true },
  links: { min: cells(1, 1), max: cells(2, 4), initial: cells(1, 2), stretches: true },
  contact: { min: cells(1, 1), max: cells(3, 1), initial: cells(2, 1), stretches: true },
  code: { min: cells(2, 1), max: cells(5, 3), initial: cells(2, 1), stretches: false },
  projects: { min: cells(1, 1), max: cells(5, 1), initial: cells(3, 1), stretches: false },
  skills: { min: cells(1, 1), max: cells(3, 2), initial: cells(2, 1), stretches: true },
  article: { min: cells(2, 1), max: cells(4, 3), initial: cells(3, 1), stretches: false },
} as const satisfies Record<string, CardRules>;

/** The most rows any kind of card covers: a stored height past it is clamped, and a form refuses one. */
export const MAX_SPAN = Math.max(...Object.values(CARD_TYPES).map((rules) => rules.max.h));

const within = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** `size` inside `rules`' limits and no wider than `columns`. */
export function clampedSize(size: CardSize, rules: CardRules, columns: number): CardSize {
  const widest = Math.min(rules.max.w, columns);
  return { w: within(size.w, Math.min(rules.min.w, widest), widest), h: within(size.h, rules.min.h, rules.max.h) };
}
