// Where the cards of a page sit on the desktop board (sh.unset.actor.page#gridPlace): five columns, sizes clamped to each
// type's limits, and a card with no layout or that overlaps an earlier one takes the next free full-width row. For
// everyone but the owner the cards then run on without the gaps of those they are not shown: web draws that, and the API
// sends no other places, since the stored ones tell where a hidden card is.

import { type CardRules, type CardSize, clampedSize, COLUMNS } from "./card-types.ts";

/** A card's cell on the page's grid: first column and row from 0, and how many of each it covers. */
export type CardLayout = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

export type Placed<T> = { readonly item: T; readonly index: number; readonly place: CardLayout };

/** The board's taken cells, as "column,row" keys. */
export class Cells {
  readonly #taken = new Set<string>();
  free(place: CardLayout): boolean {
    for (let row = place.y; row < place.y + place.h; row += 1)
      for (let column = place.x; column < place.x + place.w; column += 1)
        if (this.#taken.has(`${column},${row}`)) return false;
    return true;
  }
  take(place: CardLayout): void {
    for (let row = place.y; row < place.y + place.h; row += 1)
      for (let column = place.x; column < place.x + place.w; column += 1) this.#taken.add(`${column},${row}`);
  }
}

/** The last row a layout may start on, as sh.unset.actor.page#gridPlace bounds it. */
const LAST_ROW = 999;

/** The layout clamped to the grid and its type's size limits. */
function clamped(layout: CardLayout, rules: CardRules): CardLayout {
  const { w, h } = clampedSize(layout, rules, COLUMNS);
  const x = Math.min(layout.x, COLUMNS - Math.min(rules.min.w, COLUMNS));
  return { x, y: Math.min(layout.y, LAST_ROW), w: Math.min(w, COLUMNS - x), h };
}

export const byPlace = (a: CardLayout, b: CardLayout) => a.y - b.y || a.x - b.x;

/** The places' indexes in the order the board shows them. */
export const orderOf = (places: readonly CardLayout[]): number[] =>
  [...places.keys()].sort((a, b) => byPlace(places[a] as CardLayout, places[b] as CardLayout) || a - b);

/** Every card slides straight up until a card above blocks any of its columns, or until one row more would take it past the card before it, so closing a gap never changes the order. */
export function compacted(places: readonly CardLayout[]): CardLayout[] {
  const cells = new Cells();
  const next = [...places];
  let before: CardLayout | undefined;
  for (const index of orderOf(places)) {
    const place = places[index] as CardLayout;
    const top = before === undefined ? 0 : before.x < place.x ? before.y : before.y + 1;
    let y = place.y;
    while (y > top && cells.free({ ...place, y: y - 1, h: 1 })) y -= 1;
    before = { ...place, y };
    next[index] = before;
    cells.take(before);
  }
  return next;
}

/** Every item's place on the grid, in reading order; `rulesOf` names each item's type limits. A full-width row is as tall as a new card of its type. */
export function arrange<T>(
  items: readonly T[],
  layoutOf: (item: T) => CardLayout | null,
  rulesOf: (item: T) => CardRules,
): Placed<T>[] {
  const cells = new Cells();
  const places: CardLayout[] = [];
  let cursor = 0;
  for (const item of items) {
    const rules = rulesOf(item);
    const stored = layoutOf(item);
    let place = stored === null ? null : clamped(stored, rules);
    if (place === null || !cells.free(place)) {
      const { w, h } = clampedSize({ w: COLUMNS, h: rules.initial.h }, rules, COLUMNS);
      let row = cursor;
      while (!cells.free({ x: 0, y: row, w: COLUMNS, h })) row += 1;
      place = { x: 0, y: row, w, h };
    }
    cells.take(place);
    places.push(place);
    cursor = place.y;
  }
  const shown = compacted(places);
  return items.map((item, index) => ({ item, index, place: shown[index] as CardLayout }));
}

/** The placed items top row first, then left to right: the order a wide screen shows them in. */
export function inDisplayOrder<T>(placed: readonly Placed<T>[]): Placed<T>[] {
  return [...placed].sort((a, b) => byPlace(a.place, b.place) || a.index - b.index);
}

/** Each of `placed` (in display order) at the first cells after the one before it that are free for `sizeOf` it, on a board `columns` wide. A gap never outlasts its reason, and the same cards end in the same places again. */
export function runOn<T>(
  placed: readonly Placed<T>[],
  columns: number,
  sizeOf: (place: CardLayout) => CardSize = (place) => place,
): Placed<T>[] {
  const cells = new Cells();
  let [x, y] = [0, 0];
  return placed.map(({ item, index, place }) => {
    const { w, h } = sizeOf(place);
    // Every card is at most `columns` wide, so it fits at the start of an empty row at the latest.
    while (x + w > columns || !cells.free({ x, y, w, h })) [x, y] = x + 1 < columns ? [x + 1, y] : [0, y + 1];
    const at = { x, y, w, h };
    cells.take(at);
    return { item, index, place: at };
  });
}

/** The places of `items` as everyone but the owner gets them, in the order of `items`. */
export function arrangeAlone<T>(
  items: readonly T[],
  layoutOf: (item: T) => CardLayout | null,
  rulesOf: (item: T) => CardRules,
): Placed<T>[] {
  return runOn(inDisplayOrder(arrange(items, layoutOf, rulesOf)), COLUMNS).sort((a, b) => a.index - b.index);
}
