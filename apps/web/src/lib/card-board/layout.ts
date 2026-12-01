// Where a page's cards sit on its grid, read as sh.unset.actor.page#gridPlace describes
// (packages/lexicons/lexicons/sh/unset/actor/page.json): five columns; a card that runs past the last column is
// clamped; a card with no layout, or one that overlaps a card placed before it, takes the next free full-width row in
// reading order. Rows are as tall as their cards. Both the owner's editor and the public page draw what `arrange`
// returns, and the editor's move actions are `moved`. The cards stay in reading order (the page's `cards` order),
// which is the order a narrow screen shows them in; a wide screen places each one at its cell (cellClass).

/** A card's cell on the page's grid: first column and row from 0, and how many of each it covers. */
export type CardLayout = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

export const COLUMNS = 5;
/** The most rows one card covers here. The lexicon sets no limit; this keeps a stored value from drawing a wall. */
export const MAX_SPAN = 12;

export type Placed<T> = { readonly item: T; readonly index: number; readonly place: CardLayout };

export const sameLayout = (a: CardLayout | null, b: CardLayout | null): boolean =>
  a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);

/** Cells as "column,row" keys. */
class Cells {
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

/** The layout clamped to the grid: inside the five columns, and no taller than a reader draws. */
function clamped(layout: CardLayout): CardLayout {
  const x = Math.min(layout.x, COLUMNS - 1);
  return { x, y: layout.y, w: Math.min(layout.w, COLUMNS - x), h: Math.min(layout.h, MAX_SPAN) };
}

/** Rows no card covers are dropped, so a stored gap or a row far down the grid does not draw empty space. */
function compacted(places: readonly CardLayout[]): CardLayout[] {
  const used = new Set<number>();
  for (const place of places) for (let row = place.y; row < place.y + place.h; row += 1) used.add(row);
  const rows = [...used].sort((a, b) => a - b);
  const rank = new Map(rows.map((row, at) => [row, at]));
  return places.map((place) => ({ ...place, y: rank.get(place.y) ?? 0 }));
}

const byPlace = (a: CardLayout, b: CardLayout) => a.y - b.y || a.x - b.x;

/** Every item's place on the grid, in the page's reading order, which `items` are in; `index` is each item's place. */
export function arrange<T>(items: readonly T[], layoutOf: (item: T) => CardLayout | null): Placed<T>[] {
  const cells = new Cells();
  const places: CardLayout[] = [];
  let cursor = 0;
  for (const item of items) {
    const stored = layoutOf(item);
    let place = stored === null ? null : clamped(stored);
    if (place === null || !cells.free(place)) {
      let row = cursor;
      while (!cells.free({ x: 0, y: row, w: COLUMNS, h: 1 })) row += 1;
      place = { x: 0, y: row, w: COLUMNS, h: 1 };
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

/** The rows a cell can start on by class; a card further down (a page of many tall cards) flows into the next free row. */
export const ROW_CLASSES = 100;

/**
 * The Tailwind classes that put a cell at `place` on a wide screen. Classes rather than a style attribute: the page's
 * Content-Security-Policy refuses inline styles (vite.config.ts, `style-src-attr`), and SvelteKit 3.2.0 hashes only
 * the inline styles it writes itself. src/app.css lists every one of these for Tailwind (`@source inline`).
 */
export function cellClass(place: CardLayout): string {
  const row = place.y + 1 <= ROW_CLASSES ? ` lg:row-start-${place.y + 1}` : "";
  return `lg:col-start-${place.x + 1} lg:col-span-${place.w}${row} lg:row-span-${place.h}`;
}

export type Move = "left" | "right" | "up" | "down" | "wider" | "narrower";

function target(place: CardLayout, move: Move): CardLayout {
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
      const w = Math.min(COLUMNS, place.w + 1);
      return { ...place, w, x: Math.min(place.x, COLUMNS - w) };
    }
    case "narrower":
      return { ...place, w: Math.max(1, place.w - 1) };
  }
}

/**
 * The places after one card moves or changes width, for every card in `places` (the grid as `arrange` drew it, in
 * any order), or null when the move changes nothing. A card the moved one lands on is pushed down until it fits.
 * Moving down, the cards below claim their places first, so the moved card goes under the one it lands on and the two
 * swap; every other move claims its place first. Empty rows close up.
 */
export function moved(places: readonly CardLayout[], at: number, move: Move): CardLayout[] | null {
  const from = places[at];
  if (from === undefined) return null;
  const to = target(from, move);
  if (sameLayout(to, from)) return null;
  const others = places
    .map((place, index) => ({ place, index }))
    .filter(({ index }) => index !== at)
    .sort((a, b) => byPlace(a.place, b.place));
  const turn = move === "down" ? [...others, { place: to, index: at }] : [{ place: to, index: at }, ...others];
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
