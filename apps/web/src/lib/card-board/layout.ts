// Where a page's cards sit on the desktop board, read as sh.unset.actor.page#gridPlace describes
// (lexicons/sh/unset/actor/page.json): five columns; a card's size is clamped to its type's limits
// (@unset-sh/card-grid) and a card that runs past the last column is clamped; a card with no layout, or one that overlaps a
// card placed before it, takes the next free full-width row in reading order. Both the owner's editor and the public
// page draw what `arrange` returns, and the editor's move actions are `moved`. A tablet and a phone pack the cards in
// the desktop's display order instead (packing.ts); placement.ts names the classes that put a cell in all three.

import { type CardRules, type CardSize, clampedSize, COLUMNS, MAX_SPAN } from "@unset-sh/card-grid";

/** A card's cell on the page's grid: first column and row from 0, and how many of each it covers. */
export type CardLayout = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

export { COLUMNS } from "@unset-sh/card-grid";

export type Placed<T> = { readonly item: T; readonly index: number; readonly place: CardLayout };

/**
 * A card as a board shows it at its current width: its place there, where it comes among the `count` cards in the
 * order the board shows them, and the board's columns. `index` is its place in the page's reading order.
 */
export type Shown<T> = {
  readonly item: T;
  readonly index: number;
  readonly place: CardLayout;
  readonly position: number;
  readonly count: number;
  readonly columns: number;
};

export const sameLayout = (a: CardLayout | null, b: CardLayout | null): boolean =>
  a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);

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

/**
 * The layout clamped to the grid and its type's size limits: a card starts no further right than its least width
 * allows, no lower than the last row, and is cut at the last column.
 */
function clamped(layout: CardLayout, rules: CardRules): CardLayout {
  const { w, h } = clampedSize(layout, rules, COLUMNS);
  const x = Math.min(layout.x, COLUMNS - Math.min(rules.min.w, COLUMNS));
  return { x, y: Math.min(layout.y, LAST_ROW), w: Math.min(w, COLUMNS - x), h };
}

const byPlace = (a: CardLayout, b: CardLayout) => a.y - b.y || a.x - b.x;

/**
 * Every card slides straight up, top row first, until a card above it blocks any of its columns, so a page never
 * shows a hole above a card. A card keeps its column and size.
 */
function compacted(places: readonly CardLayout[]): CardLayout[] {
  const cells = new Cells();
  const next = [...places];
  const order = places.map((place, index) => ({ place, index })).sort((a, b) => byPlace(a.place, b.place));
  for (const { place, index } of order) {
    let y = place.y;
    while (y > 0 && cells.free({ ...place, y: y - 1, h: 1 })) y -= 1;
    next[index] = { ...place, y };
    cells.take(next[index]);
  }
  return next;
}

/**
 * Every item's place on the grid, in the page's reading order, which `items` are in; `index` is each item's place.
 * `rulesOf` names each item's type limits. A full-width row is as wide as the type allows and as tall as a new card of its type.
 */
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

/**
 * Where a new card of `size` goes: the first free cell, row by row, after the card shown last, so it joins the end of
 * the page's display order.
 */
export function placeAfter(places: readonly CardLayout[], size: CardSize): CardLayout {
  const cells = new Cells();
  for (const place of places) cells.take(place);
  const last = [...places].sort(byPlace).at(-1);
  let at = last === undefined ? { x: 0, y: 0 } : { x: last.x, y: last.y };
  for (;;) {
    const place = { ...at, ...size };
    if (place.x + place.w <= COLUMNS && cells.free(place)) return place;
    at = at.x + 1 < COLUMNS ? { x: at.x + 1, y: at.y } : { x: 0, y: at.y + 1 };
  }
}

export type Move = "left" | "right" | "up" | "down" | "wider" | "narrower";

function target(place: CardLayout, move: Move, rules: CardRules): CardLayout {
  switch (move) {
    case "left":
      return { ...place, x: Math.max(0, place.x - 1) };
    case "right":
      return { ...place, x: Math.min(COLUMNS - place.w, place.x + 1) };
    case "up":
      return { ...place, y: Math.max(0, place.y - 1) };
    case "down":
      return { ...place, y: place.y + 1 };
    case "wider": {
      const w = Math.min(COLUMNS, rules.max.w, place.w + 1);
      return { ...place, w, x: Math.min(place.x, COLUMNS - w) };
    }
    case "narrower":
      return { ...place, w: Math.max(rules.min.w, place.w - 1) };
  }
}

/**
 * The places after one card moves or changes width within its type's `rules`, for every card in `places` (the grid as
 * `arrange` drew it, in any order), or null when the move changes nothing. A card the moved one lands on is pushed down until it fits.
 * Moving down, the cards below claim their places first, so the moved card goes under the one it lands on and the two
 * swap; every other move claims its place first. Empty rows close up.
 */
export function moved(places: readonly CardLayout[], at: number, move: Move, rules: CardRules): CardLayout[] | null {
  const from = places[at];
  if (from === undefined) return null;
  return settled(places, at, target(from, move, rules), move === "down");
}

/** A card's corner, as the resize handle that drags it names it: north or south, then west or east. */
export type Corner = "nw" | "ne" | "sw" | "se";

/**
 * The place a card at `from` takes when its `corner` is dragged `wider` columns and `taller` rows larger (negative is
 * smaller), within its type's `rules` and the grid. The opposite corner stays where it is, so a west or north corner
 * moves the card's first column or row, and no edge passes the grid's.
 */
export function grown(from: CardLayout, corner: Corner, wider: number, taller: number, rules: CardRules): CardLayout {
  const within = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));
  const right = from.x + from.w;
  const bottom = from.y + from.h;
  const west = corner.endsWith("w");
  const north = corner.startsWith("n");
  const w = within(from.w + wider, rules.min.w, Math.min(rules.max.w, west ? right : COLUMNS - from.x));
  const h = within(from.h + taller, rules.min.h, north ? Math.min(rules.max.h, bottom) : rules.max.h);
  return { x: west ? right - w : from.x, y: north ? bottom - h : from.y, w, h };
}

/**
 * The places after the card at `at` is resized from its `corner` (see `grown`), or null when that changes nothing.
 * The resized card claims its cells first, and a card it now covers is pushed down until it fits, as `moved` does.
 */
export function resized(
  places: readonly CardLayout[],
  at: number,
  corner: Corner,
  wider: number,
  taller: number,
  rules: CardRules,
): CardLayout[] | null {
  const from = places[at];
  if (from === undefined) return null;
  return settled(places, at, grown(from, corner, wider, taller, rules), false);
}

/**
 * The places after the card at `at` takes `size` (its menu's size grid), within its type's `rules`, or null when that
 * changes nothing. It keeps its first row and column unless the new width runs past the last column, and then moves
 * left until it fits; a card it now covers is pushed down, as `resized` does.
 */
export function sized(
  places: readonly CardLayout[],
  at: number,
  size: CardSize,
  rules: CardRules,
): CardLayout[] | null {
  const from = places[at];
  if (from === undefined) return null;
  const { w, h } = clampedSize(size, rules, COLUMNS);
  return settled(places, at, { x: Math.min(from.x, COLUMNS - w), y: from.y, w, h }, false);
}

/**
 * The places once the card at `at` takes `to`, or null when that changes nothing. Every other card keeps its place
 * unless the moved one covers it, and then it is pushed down until it fits. With `under`, the other cards claim their
 * places first, so the moved card goes under the one it lands on instead. Empty rows close up.
 */
function settled(places: readonly CardLayout[], at: number, to: CardLayout, under: boolean): CardLayout[] | null {
  if (sameLayout(to, places[at] ?? null)) return null;
  const others = places
    .map((place, index) => ({ place, index }))
    .filter(({ index }) => index !== at)
    .sort((a, b) => byPlace(a.place, b.place));
  const turn = under ? [...others, { place: to, index: at }] : [{ place: to, index: at }, ...others];
  const cells = new Cells();
  const next: CardLayout[] = [...places];
  for (const { place, index } of turn) {
    let settled = place;
    while (!cells.free(settled)) settled = { ...settled, y: settled.y + 1 };
    cells.take(settled);
    next[index] = settled;
  }
  const shown = compacted(next);
  return shown.every((place, index) => sameLayout(place, places[index] ?? null)) ? null : shown;
}

/** A layout as a form field carries it: "x,y,w,h", each a whole number in the grid's bounds. */
export function layoutField(layout: CardLayout): string {
  return `${layout.x},${layout.y},${layout.w},${layout.h}`;
}

/** The layout a form field names, or null when it is not one (see layoutField). */
export function parseLayoutField(value: string): CardLayout | null {
  const parts = value.split(",");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,4}$/.test(part))) return null;
  const [x, y, w, h] = parts.map(Number) as [number, number, number, number];
  if (x >= COLUMNS || w < 1 || x + w > COLUMNS || h < 1 || h > MAX_SPAN) return null;
  return { x, y, w, h };
}
