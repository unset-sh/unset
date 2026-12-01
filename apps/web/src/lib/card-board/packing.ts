// How the board packs its cards on a tablet (three columns) and a phone (two), where the desktop's places do not fit.
// Never stored: the page record holds the desktop places only (sh.unset.actor.page#gridPlace), and both narrower
// packings are derived from them here, following the design review's interactive mockup (pack, spanW, spanH; Alex,
// 2026-12-01). The cards go in the desktop's display order; each hole takes the first card in that order that fits it,
// so a later card may fill an earlier hole, and a hole no card fits stays. Then the cards whose content reflows stretch
// into the holes beside and below them, within their type's limits, so the board ends square. A card's saved size
// never changes here.

import type { CardRules } from "@unset-sh/card-grid";
import { type CardLayout, Cells, type Placed } from "./layout.ts";

/** The columns the board packs for: three on a tablet, two on a phone. */
export type Columns = 3 | 2;

/** The cells a card's desktop size covers on `columns`. */
function spanned({ w, h }: CardLayout, columns: Columns): { w: number; h: number } {
  return columns === 3 ? { w: Math.min(w, 3), h } : { w: w === 1 ? 1 : 2, h: Math.min(h, 2) };
}

/**
 * The cards of `placed`, which is the desktop's display order (layout.ts `inDisplayOrder`), each at its place on a
 * board `columns` wide, in the order this board shows them: top row first, then left to right. `rulesOf` names each
 * item's type limits, which bound a stretch.
 */
export function pack<T>(placed: readonly Placed<T>[], columns: Columns, rulesOf: (item: T) => CardRules): Placed<T>[] {
  const cells = new Cells();
  const left = [...placed];
  const out: { item: T; index: number; place: CardLayout }[] = [];
  const fits = (place: CardLayout) => place.x + place.w <= columns && cells.free(place);
  let x = 0;
  let y = 0;
  const next = () => {
    x += 1;
    if (x >= columns) {
      x = 0;
      y += 1;
    }
  };
  while (left.length > 0) {
    if (!cells.free({ x, y, w: 1, h: 1 })) {
      next();
      continue;
    }
    // Every card is at most `columns` wide, so the first one left always fits at the start of an empty row.
    const k = left.findIndex(({ place }) => fits({ x, y, ...spanned(place, columns) }));
    if (k < 0) {
      next();
      continue;
    }
    const [{ item, index, place }] = left.splice(k, 1) as [Placed<T>];
    const at = { x, y, ...spanned(place, columns) };
    cells.take(at);
    out.push({ item, index, place: at });
  }
  const rows = Math.max(0, ...out.map(({ place }) => place.y + place.h));
  // Two passes over the cards, last first, as the mockup stretches them.
  for (let pass = 0; pass < 2; pass += 1) {
    for (const card of [...out].reverse()) {
      const rules = rulesOf(card.item);
      if (!rules.stretches) continue;
      const { x: cx, y: cy } = card.place;
      let { w, h } = card.place;
      const widest = Math.min(rules.max.w, columns);
      while (w < widest && cx + w < columns && cells.free({ x: cx + w, y: cy, w: 1, h })) {
        cells.take({ x: cx + w, y: cy, w: 1, h });
        w += 1;
      }
      while (h < rules.max.h && cy + h < rows && cells.free({ x: cx, y: cy + h, w, h: 1 })) {
        cells.take({ x: cx, y: cy + h, w, h: 1 });
        h += 1;
      }
      card.place = { x: cx, y: cy, w, h };
    }
  }
  // The holes were filled row by row, so `out` is already in the order this board shows the cards.
  return out;
}
