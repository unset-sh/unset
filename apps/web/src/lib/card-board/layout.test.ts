import { describe, expect, test } from "vitest";
import { CARD_TYPES, type CardRules } from "@unset-sh/card-grid";
import {
  arrange,
  type CardLayout,
  grown,
  inDisplayOrder,
  layoutField,
  moved,
  parseLayoutField,
  placeAfter,
  resized,
  sized,
} from "./layout.ts";

const at = (x: number, y: number, w: number, h = 1): CardLayout => ({ x, y, w, h });
/** A card that may take any size, so the grid's own rules show on their own. */
const ANY: CardRules = {
  min: { w: 1, h: 1 },
  max: { w: 5, h: 4 },
  initial: { w: 1, h: 1 },
  stretches: false,
  surfaces: [],
};
const TEXT = CARD_TYPES.text;
const placesOf = (layouts: readonly (CardLayout | null)[], rules: CardRules = ANY) =>
  arrange(
    layouts,
    (layout) => layout,
    () => rules,
  ).map(({ index, place }) => [index, place]);

describe("arrange", () => {
  test("cards with no layout take full-width rows in reading order", () => {
    expect(placesOf([null, null])).toEqual([
      [0, at(0, 0, 5)],
      [1, at(0, 1, 5)],
    ]);
  });

  test("cards stay in reading order, and display order is top row first and then left to right", () => {
    const placed = arrange(
      [at(3, 0, 2), at(0, 1, 5), at(0, 0, 3)],
      (layout) => layout,
      () => ANY,
    );
    expect(placed.map(({ index }) => index)).toEqual([0, 1, 2]);
    expect(inDisplayOrder(placed).map(({ index, place }) => [index, place])).toEqual([
      [2, at(0, 0, 3)],
      [0, at(3, 0, 2)],
      [1, at(0, 1, 5)],
    ]);
  });

  test("a card past the last column is clamped to the grid", () => {
    expect(placesOf([at(7, 0, 9)])).toEqual([[0, at(4, 0, 1)]]);
    expect(placesOf([at(2, 0, 9)])).toEqual([[0, at(2, 0, 3)]]);
  });

  test("a card far down the page slides up to the top without walking every row", () => {
    const started = performance.now();
    expect(placesOf([at(0, Number.MAX_SAFE_INTEGER, 1)])).toEqual([[0, at(0, 0, 1)]]);
    expect(performance.now() - started).toBeLessThan(100);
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

  test("a stored size outside the card's type limits is clamped, never refused", () => {
    expect(placesOf([at(0, 0, 1, 1), at(4, 3, 5, 9)], TEXT)).toEqual([
      [0, at(0, 0, 2, 1)],
      [1, at(3, 0, 2, 4)],
    ]);
  });

  test("a card with no layout takes a full-width row as tall as a new card of its type", () => {
    expect(placesOf([null, null], TEXT)).toEqual([
      [0, at(0, 0, 5, 2)],
      [1, at(0, 2, 5, 2)],
    ]);
  });

  test("a card slides straight up into the free space above it, keeping its column and height", () => {
    expect(placesOf([at(0, 0, 2, 2), at(2, 40, 3)])).toEqual([
      [0, at(0, 0, 2, 2)],
      [1, at(2, 0, 3)],
    ]);
    // Two staggered cards end side by side.
    expect(placesOf([at(2, 0, 2), at(0, 1, 2)])).toEqual([
      [0, at(2, 0, 2)],
      [1, at(0, 0, 2)],
    ]);
  });

  test("beside a tall card, short cards stack and a card below fills only the space its width fits", () => {
    expect(placesOf([at(0, 0, 2, 3), at(2, 0, 3), at(2, 2, 3), at(0, 5, 5)])).toEqual([
      [0, at(0, 0, 2, 3)],
      [1, at(2, 0, 3)],
      [2, at(2, 1, 3)],
      [3, at(0, 3, 5)],
    ]);
  });
});

describe("moved", () => {
  const rows = [at(0, 0, 5), at(0, 1, 5)];

  test("moving a card up or down swaps it with the card it lands on", () => {
    expect(moved(rows, 1, "up", ANY)).toEqual([at(0, 1, 5), at(0, 0, 5)]);
    expect(moved(rows, 0, "down", ANY)).toEqual([at(0, 1, 5), at(0, 0, 5)]);
  });

  test("a move that changes nothing is null", () => {
    expect(moved(rows, 0, "up", ANY)).toBeNull();
    expect(moved(rows, 1, "down", ANY)).toBeNull();
    expect(moved(rows, 0, "wider", ANY)).toBeNull();
    expect(moved(rows, 0, "left", ANY)).toBeNull();
    expect(moved([at(0, 0, 1)], 0, "narrower", ANY)).toBeNull();
    expect(moved(rows, 5, "up", ANY)).toBeNull();
  });

  test("a narrower card makes room beside it, and moves into it", () => {
    const narrow = moved(rows, 0, "narrower", ANY);
    expect(narrow).toEqual([at(0, 0, 4), at(0, 1, 5)]);
    expect(moved(narrow ?? [], 0, "right", ANY)).toEqual([at(1, 0, 4), at(0, 1, 5)]);
  });

  test("a card at the right edge widens to the left", () => {
    expect(moved([at(3, 0, 2)], 0, "wider", ANY)).toEqual([at(2, 0, 3)]);
  });

  test("a card the moved one lands on is pushed down, and so is every card it then lands on", () => {
    const side = [at(0, 0, 2), at(2, 0, 3), at(0, 1, 5)];
    expect(moved(side, 0, "wider", ANY)).toEqual([at(0, 0, 3), at(2, 1, 3), at(0, 2, 5)]);
  });

  test("a card widens and narrows only within its type's limits", () => {
    expect(moved([at(0, 0, 2, 2)], 0, "narrower", TEXT)).toBeNull();
    expect(moved([at(0, 0, 2, 2)], 0, "wider", TEXT)).toEqual([at(0, 0, 3, 2)]);
    expect(moved([at(0, 0, 2, 1)], 0, "wider", { ...ANY, max: { w: 2, h: 1 } })).toBeNull();
  });
});

describe("placeAfter", () => {
  test("a new card takes the first free cell after the card shown last", () => {
    expect(placeAfter([], TEXT.initial)).toEqual(at(0, 0, 2, 2));
    expect(placeAfter([at(0, 0, 2, 2)], TEXT.initial)).toEqual(at(2, 0, 2, 2));
    expect(placeAfter([at(0, 0, 2, 2), at(2, 0, 2, 2)], TEXT.initial)).toEqual(at(0, 2, 2, 2));
  });

  test("it never goes into a hole before the last card", () => {
    expect(placeAfter([at(3, 0, 2, 2), at(0, 2, 2, 1)], TEXT.initial)).toEqual(at(2, 2, 2, 2));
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

describe("grown", () => {
  test("a south-east corner keeps the card's first column and row", () => {
    expect(grown(at(1, 1, 2, 2), "se", 1, 1, TEXT)).toEqual(at(1, 1, 3, 3));
    expect(grown(at(1, 1, 3, 3), "se", -1, -1, TEXT)).toEqual(at(1, 1, 2, 2));
  });

  test("a north-west corner keeps the last column and row, so the card's first ones move", () => {
    expect(grown(at(2, 2, 2, 2), "nw", 1, 1, TEXT)).toEqual(at(1, 1, 3, 3));
    expect(grown(at(1, 1, 3, 3), "nw", -1, 0, TEXT)).toEqual(at(2, 1, 2, 3));
    expect(grown(at(0, 0, 2, 2), "ne", 0, 1, TEXT)).toEqual(at(0, 0, 2, 2));
    expect(grown(at(3, 1, 2, 2), "sw", 2, 0, TEXT)).toEqual(at(1, 1, 4, 2));
  });

  test("stays within the type's limits and the grid's edges", () => {
    expect(grown(at(0, 0, 2, 2), "se", -1, -1, TEXT)).toEqual(at(0, 0, 2, 1));
    expect(grown(at(0, 0, 2, 2), "se", 9, 9, TEXT)).toEqual(at(0, 0, 5, 4));
    expect(grown(at(2, 0, 2, 2), "se", 2, 0, TEXT)).toEqual(at(2, 0, 3, 2));
    expect(grown(at(1, 0, 2, 2), "nw", 3, 0, TEXT)).toEqual(at(0, 0, 3, 2));
  });
});

describe("resized", () => {
  test("pushes a card the resized one now covers down, and is null when nothing changes", () => {
    const places = [at(0, 0, 2, 2), at(2, 0, 2, 2)];
    expect(resized(places, 0, "se", 1, 0, TEXT)).toEqual([at(0, 0, 3, 2), at(2, 2, 2, 2)]);
    expect(resized(places, 0, "se", -1, 0, TEXT)).toBeNull();
    expect(resized(places, 5, "se", 1, 0, TEXT)).toBeNull();
  });

  test("growing up takes the rows above and pushes the card there below it", () => {
    const places = [at(0, 0, 2, 2), at(0, 2, 2, 2)];
    expect(resized(places, 1, "nw", 0, 1, TEXT)).toEqual([at(0, 3, 2, 2), at(0, 0, 2, 3)]);
  });
});

describe("sized", () => {
  test("takes the size where it is, pushing a card it now covers down", () => {
    const places = [at(0, 0, 2, 2), at(2, 0, 2, 2)];
    expect(sized(places, 0, { w: 3, h: 3 }, TEXT)).toEqual([at(0, 0, 3, 3), at(2, 3, 2, 2)]);
    expect(sized(places, 0, { w: 2, h: 2 }, TEXT)).toBeNull();
  });

  test("moves left when the new width runs past the last column, and keeps to the type's limits", () => {
    expect(sized([at(3, 0, 2, 2)], 0, { w: 4, h: 2 }, TEXT)).toEqual([at(1, 0, 4, 2)]);
    expect(sized([at(0, 0, 2, 2)], 0, { w: 1, h: 9 }, TEXT)).toEqual([at(0, 0, 2, 4)]);
  });
});
