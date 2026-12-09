// The classes that put a card's cell on the board in each of its three packings. Classes, not style attributes, because
// the page's CSP refuses inline styles. Tablet and phone use Tailwind container-query variants on the board; brand's
// recipe changes --board-columns at the same widths, which placement.test.ts checks along with src/app.css's `@source inline`.

import type { CardLayout } from "./layout.ts";

/** The widths below which the board packs for a tablet and for a phone, in CSS pixels of the board's own width. */
export const BELOW = { tablet: 930, phone: 590 } as const;

/** The rows a cell can start on by class; a card further down (a page of many tall cards) flows into the next free row. */
export const ROW_CLASSES = 100;

/** One packing's classes. A row past ROW_CLASSES flows; on a narrower board it says so, or the wider board's would hold. */
function classes(prefix: string, place: CardLayout): string[] {
  const row = place.y + 1 <= ROW_CLASSES ? `row-start-${place.y + 1}` : prefix === "" ? null : "row-start-auto";
  return [`col-start-${place.x + 1}`, `col-span-${place.w}`, ...(row === null ? [] : [row]), `row-span-${place.h}`].map(
    (name) => `${prefix}${name}`,
  );
}

/** The classes that place a cell at `desktop`, and at `tablet` and `phone` on the narrower boards. */
export function cellClasses(desktop: CardLayout, tablet: CardLayout, phone: CardLayout): string {
  return [
    ...classes("", desktop),
    ...classes(`@max-[${BELOW.tablet}px]:`, tablet),
    ...classes(`@max-[${BELOW.phone}px]:`, phone),
  ].join(" ");
}
