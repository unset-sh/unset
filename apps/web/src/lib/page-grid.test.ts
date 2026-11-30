import { describe, expect, test } from "vitest";
import { arrange, type CardLayout, layoutField, moved, parseLayoutField } from "./page-grid.ts";

const at = (x: number, y: number, w: number, h = 1): CardLayout => ({ x, y, w, h });
const placesOf = (layouts: readonly (CardLayout | null)[]) =>
  arrange(layouts, (layout) => layout).map(({ index, place }) => [index, place]);

describe("arrange", () => {
  test("cards with no layout take full-width rows in reading order", () => {
    expect(placesOf([null, null])).toEqual([
      [0, at(0, 0, 5)],
      [1, at(0, 1, 5)],
    ]);
  });

  test("laid-out cards come back in display order, top row first and then left to right", () => {
    expect(placesOf([at(3, 0, 2), at(0, 1, 5), at(0, 0, 3)])).toEqual([
      [2, at(0, 0, 3)],
      [0, at(3, 0, 2)],
      [1, at(0, 1, 5)],
    ]);
  });

  test("a card past the last column is clamped to the grid", () => {
    expect(placesOf([at(7, 0, 9)])).toEqual([[0, at(4, 0, 1)]]);
    expect(placesOf([at(2, 0, 9)])).toEqual([[0, at(2, 0, 3)]]);
  });

  test("a card that overlaps one placed before it takes the next free full-width row", () => {
    expect(placesOf([at(0, 0, 3), at(2, 0, 3), null])).toEqual([
      [0, at(0, 0, 3)],
      [1, at(0, 1, 5)],
      [2, at(0, 2, 5)],
    ]);
  });

  test("a card with no layout goes after the card before it, never above it", () => {
    expect(placesOf([at(0, 3, 2), null])).toEqual([
      [0, at(0, 0, 2)],
      [1, at(0, 1, 5)],
    ]);
  });

  test("empty rows close up, and a tall card keeps its height", () => {
    expect(placesOf([at(0, 0, 2, 2), at(2, 40, 3)])).toEqual([
      [0, at(0, 0, 2, 2)],
      [1, at(2, 2, 3)],
    ]);
  });
});

describe("moved", () => {
  const rows = [at(0, 0, 5), at(0, 1, 5)];

  test("moving a card up or down swaps it with the card it lands on", () => {
    expect(moved(rows, 1, "up")).toEqual([at(0, 1, 5), at(0, 0, 5)]);
    expect(moved(rows, 0, "down")).toEqual([at(0, 1, 5), at(0, 0, 5)]);
  });

  test("a move that changes nothing is null", () => {
    expect(moved(rows, 0, "up")).toBeNull();
    expect(moved(rows, 1, "down")).toBeNull();
    expect(moved(rows, 0, "wider")).toBeNull();
    expect(moved(rows, 0, "left")).toBeNull();
    expect(moved([at(0, 0, 1)], 0, "narrower")).toBeNull();
    expect(moved(rows, 5, "up")).toBeNull();
  });

  test("a narrower card makes room beside it, and moves into it", () => {
    const narrow = moved(rows, 0, "narrower");
    expect(narrow).toEqual([at(0, 0, 4), at(0, 1, 5)]);
    expect(moved(narrow ?? [], 0, "right")).toEqual([at(1, 0, 4), at(0, 1, 5)]);
  });

  test("a card at the right edge widens to the left", () => {
    expect(moved([at(3, 0, 2)], 0, "wider")).toEqual([at(2, 0, 3)]);
  });

  test("a card the moved one lands on is pushed down, and so is every card it then lands on", () => {
    const side = [at(0, 0, 2), at(2, 0, 3), at(0, 1, 5)];
    expect(moved(side, 0, "wider")).toEqual([at(0, 0, 3), at(2, 1, 3), at(0, 2, 5)]);
  });
});

describe("layout fields", () => {
  test("a layout goes through its form field unchanged", () => {
    expect(parseLayoutField(layoutField(at(1, 7, 3, 2)))).toEqual(at(1, 7, 3, 2));
  });

  test("anything that is not a place on the grid is refused", () => {
    for (const value of ["", "1,2,3", "1,2,3,4,5", "-1,0,1,1", "0,0,0,1", "4,0,2,1", "5,0,1,1", "0,0,1,0", "a,b,c,d"])
      expect(parseLayoutField(value), value).toBeNull();
    expect(parseLayoutField("0,0,1,13")).toBeNull();
    expect(parseLayoutField("0,99999,1,1")).toBeNull();
  });
});
