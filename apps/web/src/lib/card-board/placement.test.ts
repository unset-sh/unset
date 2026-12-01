import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { MAX_SPAN } from "@unset-sh/card-grid";
import { type CardLayout, COLUMNS } from "./layout.ts";
import { BELOW, cellClasses, ROW_CLASSES } from "./placement.ts";

const at = (x: number, y: number, w: number, h: number): CardLayout => ({ x, y, w, h });
const SRC = join(import.meta.dirname, "..", "..");

/** The class names an `@source inline(...)` line lists, with Tailwind's brace ranges ({1..5}) spelled out. */
function inlined(css: string): Set<string> {
  const listed = /@source inline\("([^"]*)"\);/.exec(css)?.[1] ?? "";
  const names = new Set<string>();
  for (const token of listed.split(" ")) {
    const range = /^(.*)\{(\d+)\.\.(\d+)\}$/.exec(token);
    if (range === null) names.add(token);
    else for (let n = Number(range[2]); n <= Number(range[3]); n += 1) names.add(`${range[1]}${n}`);
  }
  return names;
}

/** Every place a card can take on a board `columns` wide, `tallest` rows at most, one row past the classed ones. */
function* places(columns: number, tallest: number): Generator<CardLayout> {
  for (let y = 0; y <= ROW_CLASSES; y += 1)
    for (let x = 0; x < columns; x += 1)
      for (let w = 1; x + w <= columns; w += 1) for (let h = 1; h <= tallest; h += 1) yield at(x, y, w, h);
}

describe("cellClasses", () => {
  test("names each packing's column, span and row, the narrower ones under their container widths", () => {
    expect(cellClasses(at(1, 0, 3, 2), at(0, 4, 3, 2), at(0, 9, 2, 2))).toBe(
      "col-start-2 col-span-3 row-start-1 row-span-2 " +
        "@max-[930px]:col-start-1 @max-[930px]:col-span-3 @max-[930px]:row-start-5 @max-[930px]:row-span-2 " +
        "@max-[590px]:col-start-1 @max-[590px]:col-span-2 @max-[590px]:row-start-10 @max-[590px]:row-span-2",
    );
  });

  test("a row past the listed classes flows: left out on the desktop, reset on the narrower boards", () => {
    const far = at(0, ROW_CLASSES, 2, 2);
    const names = cellClasses(far, far, far).split(" ");
    expect(names.filter((name) => name.includes("row-start"))).toEqual([
      "@max-[930px]:row-start-auto",
      "@max-[590px]:row-start-auto",
    ]);
  });

  test("app.css lists every class it can give, for every packing", () => {
    const listed = inlined(readFileSync(join(SRC, "app.css"), "utf8"));
    const missing = new Set<string>();
    const check = (names: string) => {
      for (const name of names.split(" ")) if (!listed.has(name)) missing.add(name);
    };
    const one = at(0, 0, 1, 1);
    for (const place of places(COLUMNS, MAX_SPAN)) check(cellClasses(place, one, one));
    for (const place of places(3, MAX_SPAN)) check(cellClasses(one, place, one));
    for (const place of places(2, MAX_SPAN)) check(cellClasses(one, one, place));
    expect([...missing]).toEqual([]);
  });
});

describe("brand's board", () => {
  test("changes its columns at the widths the classes use", () => {
    const css = readFileSync(join(SRC, "..", "..", "..", "packages", "brand", "src", "recipes.css"), "utf8");
    const queries = [...css.matchAll(/@container ([^{]*)\{[^{}]*\[data-board-cells\] \{--board-columns:(\d)/g)].map(
      ([, query, columns]) => [query?.trim(), Number(columns)],
    );
    expect(queries).toEqual([
      [`(width < ${BELOW.tablet}px)`, 3],
      [`(width < ${BELOW.phone}px)`, 2],
    ]);
  });
});
