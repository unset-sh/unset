import { describe, expect, test } from "bun:test";
import { CARD_TYPES, clampedSize, COLUMNS, fitsBoard, MAX_SPAN, UNKNOWN_KIND } from "./card-types.ts";

describe("card types", () => {
  test("every type starts at a size inside its own limits", () => {
    for (const [name, rules] of Object.entries(CARD_TYPES))
      expect(clampedSize(rules.initial, rules, 5), name).toEqual(rules.initial);
  });

  test("a text card starts two by two, and is clamped to two by two up to five by four", () => {
    const text = CARD_TYPES.text;
    expect(text.initial).toEqual({ w: 2, h: 2 });
    expect(clampedSize({ w: 1, h: 1 }, text, 5)).toEqual({ w: 2, h: 2 });
    expect(clampedSize({ w: 9, h: 12 }, text, 5)).toEqual({ w: 5, h: 4 });
  });

  test("no card is wider than the board it is on", () => {
    expect(clampedSize({ w: 5, h: 2 }, CARD_TYPES.text, 3)).toEqual({ w: 3, h: 2 });
    expect(clampedSize({ w: 5, h: 2 }, CARD_TYPES.text, 1)).toEqual({ w: 1, h: 2 });
  });

  test("the tallest span is the tallest any type allows", () => {
    expect(MAX_SPAN).toBe(4);
  });

  test("a card of a kind this version does not know takes one by one up to five by four, and no surface", () => {
    expect(UNKNOWN_KIND.min).toEqual({ w: 1, h: 1 });
    expect(UNKNOWN_KIND.max).toEqual({ w: 5, h: 4 });
    expect(UNKNOWN_KIND.surfaces).toEqual([]);
    for (const [name, rules] of Object.entries(CARD_TYPES)) {
      expect(fitsBoard({ x: 0, y: 0, ...rules.min }, UNKNOWN_KIND), name).toBe(true);
      expect(fitsBoard({ x: 0, y: 0, ...rules.max }, UNKNOWN_KIND), name).toBe(true);
    }
  });

  test("the board has five columns", () => {
    expect(COLUMNS).toBe(5);
  });

  test("a text card fits the board inside its limits, and nowhere else", () => {
    const text = CARD_TYPES.text;
    expect(fitsBoard({ x: 0, y: 0, w: 2, h: 2 }, text)).toBe(true);
    expect(fitsBoard({ x: 3, y: 7, w: 2, h: 4 }, text)).toBe(true);
    expect(fitsBoard({ x: 0, y: 0, w: 5, h: 2 }, text)).toBe(true);
    expect(fitsBoard({ x: 0, y: 0, w: 6, h: 2 }, text), "too wide").toBe(false);
    expect(fitsBoard({ x: 4, y: 0, w: 2, h: 2 }, text), "past the last column").toBe(false);
    expect(fitsBoard({ x: 0, y: 0, w: 1, h: 1 }, text), "too small").toBe(false);
    expect(fitsBoard({ x: 0, y: 0, w: 2, h: 5 }, text), "too tall").toBe(false);
    expect(fitsBoard({ x: -1, y: 0, w: 2, h: 2 }, text), "left of the board").toBe(false);
    expect(fitsBoard({ x: 0, y: 0.5, w: 2, h: 2 }, text), "between rows").toBe(false);
  });
});
