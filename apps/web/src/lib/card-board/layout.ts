// Where a page's cards sit on the desktop board (sh.unset.actor.page#gridPlace): five columns, sizes clamped to each
// type's limits (@unset-sh/card-grid), and a card with no layout or that overlaps an earlier one takes the next free
// full-width row. The owner's editor and the public page draw what `arrange` returns; a tablet and a phone pack the
// cards in the desktop's display order instead (packing.ts, placement.ts).

import { type CardRules, type CardSize, clampedSize, COLUMNS, MAX_SPAN } from "@unset-sh/card-grid";

/** A card's cell on the page's grid: first column and row from 0, and how many of each it covers. */
export type CardLayout = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

export { COLUMNS } from "@unset-sh/card-grid";

export type Placed<T> = { readonly item: T; readonly index: number; readonly place: CardLayout };

/** A card as a board shows it at its current width: its place, its position among the `count` cards in display order, and the board's columns. `index` is its place in reading order. */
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

/** The layout clamped to the grid and its type's size limits. */
function clamped(layout: CardLayout, rules: CardRules): CardLayout {
  const { w, h } = clampedSize(layout, rules, COLUMNS);
  const x = Math.min(layout.x, COLUMNS - Math.min(rules.min.w, COLUMNS));
  return { x, y: Math.min(layout.y, LAST_ROW), w: Math.min(w, COLUMNS - x), h };
}

const byPlace = (a: CardLayout, b: CardLayout) => a.y - b.y || a.x - b.x;

/** The places' indexes in the order the board shows them. */
const orderOf = (places: readonly CardLayout[]): number[] =>
  [...places.keys()].sort((a, b) => byPlace(places[a] as CardLayout, places[b] as CardLayout) || a - b);

/** Every card slides straight up until a card above blocks any of its columns, or until one row more would take it past the card before it, so closing a gap never changes the order. */
function compacted(places: readonly CardLayout[]): CardLayout[] {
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

/** Where a new card of `size` goes: the first free cell after the card shown last. */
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

/** One change to a card: a cell across or down the grid, a step in reading order, or a column of width. */
export type Move = "left" | "right" | "up" | "down" | "earlier" | "later" | "wider" | "narrower";

function target(place: CardLayout, move: Exclude<Move, "earlier" | "later">, rules: CardRules): CardLayout {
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
 * The places after one card moves or changes width within its type's `rules`, or null when nothing changes. Earlier
 * and later change places with the next card in reading order, and a width keeps the order. A move across the grid
 * pushes a card it lands on down until it fits; moving down, the cards below claim their places first, so the two swap.
 */
export function moved(places: readonly CardLayout[], at: number, move: Move, rules: CardRules): CardLayout[] | null {
  const from = places[at];
  if (from === undefined) return null;
  if (move === "earlier" || move === "later") return stepped(places, at, move);
  const to = target(from, move, rules);
  return move === "wider" || move === "narrower" ? reshaped(places, at, to) : settled(places, at, to, move === "down");
}

/** The places once the card at `at` changes places with the one before or after it in reading order, or null at that end. The later of the two takes the other's first cell, and the other the first free cells after it. */
function stepped(places: readonly CardLayout[], at: number, step: "earlier" | "later"): CardLayout[] | null {
  const order = orderOf(places);
  const first = order.indexOf(at) - (step === "earlier" ? 1 : 0);
  const [passed, passing] = [order[first], order[first + 1]];
  if (passed === undefined || passing === undefined) return null;
  const { x, y } = places[passed] as CardLayout;
  const { w, h } = places[passing] as CardLayout;
  order.splice(first, 2, passing, passed);
  return flowed(places.with(passing, { x: Math.min(x, COLUMNS - w), y, w, h }), order);
}

/** The places once the card at `at` takes `to`, its size changed, or null when nothing changes. The order stays: a card it now covers, and any that no longer fits after it, takes the next free cells. */
function reshaped(places: readonly CardLayout[], at: number, to: CardLayout): CardLayout[] | null {
  const from = places[at] as CardLayout;
  if (sameLayout(to, from)) return null;
  const order = orderOf(places);
  const earlier = order.slice(0, order.indexOf(at)).map((index) => places[index] as CardLayout);
  const cells = new Cells();
  for (const place of earlier) cells.take(place);
  const before = earlier.at(-1);
  // Growing up or to the left takes only free cells after the card before it; else the card grows from where it starts.
  const fits = cells.free(to) && (before === undefined || byPlace(before, to) < 0);
  const next = flowed(places.with(at, fits ? to : { ...to, x: Math.min(from.x, COLUMNS - to.w), y: from.y }), order);
  return next.every((place, index) => sameLayout(place, places[index] ?? null)) ? null : next;
}

/** The places with the cards in `order`: each keeps its own place when that is free and after the card before it, and else takes the first free cells after that card. Empty rows close up. */
function flowed(places: readonly CardLayout[], order: readonly number[]): CardLayout[] {
  const cells = new Cells();
  const next = [...places];
  let before: CardLayout | undefined;
  for (const index of order) {
    let place = places[index] as CardLayout;
    if (before !== undefined && byPlace(before, place) >= 0) place = { ...place, x: before.x, y: before.y };
    while (place.x + place.w > COLUMNS || !cells.free(place))
      place = place.x + 1 < COLUMNS ? { ...place, x: place.x + 1 } : { ...place, x: 0, y: place.y + 1 };
    cells.take(place);
    next[index] = place;
    before = place;
  }
  return compacted(next);
}

/** A card's corner, as the resize handle that drags it names it: north or south, then west or east. */
export type Corner = "nw" | "ne" | "sw" | "se";

/** The place a card at `from` takes when its `corner` is dragged `wider` columns and `taller` rows larger (negative is smaller). The opposite corner stays, and no edge passes the grid's. */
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

/** The places after the card at `at` is resized from its `corner` (see `grown`), or null when nothing changes. The order stays, as `moved` says of a width. */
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
  return reshaped(places, at, grown(from, corner, wider, taller, rules));
}

/** The places after the card at `at` takes `size`, or null when nothing changes. It moves left if the new width runs past the last column, or to the next row where a card before it is in the way; the order stays. */
export function sized(
  places: readonly CardLayout[],
  at: number,
  size: CardSize,
  rules: CardRules,
): CardLayout[] | null {
  const from = places[at];
  if (from === undefined) return null;
  const { w, h } = clampedSize(size, rules, COLUMNS);
  return reshaped(places, at, { x: Math.min(from.x, COLUMNS - w), y: from.y, w, h });
}

/** The places once the card at `at` takes `to`, or null when nothing changes. A covered card is pushed down; with `under`, the others claim their places first. Empty rows close up. */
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

/** The places a form field carries, ";" between them and "none" for no layout. */
export const placesField = (places: readonly (CardLayout | null)[]): string =>
  places.map((place) => (place === null ? "none" : layoutField(place))).join(";");

/** The one or two places a form field names, or null when it does not (see placesField). */
export function parsePlacesField(value: string): (CardLayout | null)[] | null {
  const parts = value.split(";");
  const places = parts.map((part) => (part === "none" ? null : parseLayoutField(part)));
  return parts.length > 2 || places.some((place, at) => place === null && parts[at] !== "none") ? null : places;
}

/** The layout a form field names, or null when it is not one (see layoutField). */
export function parseLayoutField(value: string): CardLayout | null {
  const parts = value.split(",");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,4}$/.test(part))) return null;
  const [x, y, w, h] = parts.map(Number) as [number, number, number, number];
  if (x >= COLUMNS || w < 1 || x + w > COLUMNS || h < 1 || h > MAX_SPAN) return null;
  return { x, y, w, h };
}
