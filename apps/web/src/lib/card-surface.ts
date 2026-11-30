// How a card's outer surface is drawn: sh.unset.card `surface` (packages/lexicons/lexicons/sh/unset/card.json).
// Absent or unknown means filled. Brand draws each one from the card's `data-surface` (packages/brand/src/recipes.css).

export const SURFACES = ["filled", "outlined", "plain"] as const;
export type Surface = (typeof SURFACES)[number];

export const isSurface = (value: unknown): value is Surface => SURFACES.some((surface) => surface === value);
