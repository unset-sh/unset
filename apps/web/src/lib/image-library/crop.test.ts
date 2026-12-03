import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { acceptedCrop, aspectFor, ASPECTS, type Aspect, cropAt, MAX_ZOOM, zoomOf } from "./crop.ts";

const aspects = Object.keys(ASPECTS) as Aspect[];

describe("cropAt", () => {
  test("every window, at any zoom, on any size up to 12000 px, keeps its aspect and fits", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12000 }),
        fc.integer({ min: 1, max: 12000 }),
        fc.constantFrom(...aspects),
        fc.double({ min: 1, max: MAX_ZOOM, noNaN: true }),
        fc.integer({ min: -20000, max: 20000 }),
        fc.integer({ min: -20000, max: 20000 }),
        (width, height, aspect, zoom, x, y) => {
          const pixels = { width, height };
          const crop = cropAt(aspect, pixels, { x, y, zoom });
          expect(crop).toBeDefined();
          if (crop !== undefined) expect(acceptedCrop(pixels, crop)).toBe(crop);
        },
      ),
    );
  });

  test("at zoom 1 the window is the largest that fits, whatever the size's factors", () => {
    // 6000 by 4000 stored at 2560 by 1707: a tall window is the full height, half as wide.
    expect(cropAt("1:2", { width: 2560, height: 1707 })).toEqual({
      aspect: "1:2",
      x: 3333,
      y: 0,
      width: 3334,
      height: 10000,
    });
    expect(cropAt("2:1", { width: 2557, height: 2551 })).toMatchObject({ x: 0, width: 10000, height: 5012 });
  });

  test("the window is centred where asked and stays inside past an edge", () => {
    const pixels = { width: 1920, height: 1080 };
    expect(cropAt("1:1", pixels)).toEqual({ aspect: "1:1", x: 2188, y: 0, width: 5625, height: 10000 });
    expect(cropAt("1:1", pixels, { x: 99999, y: -5 })).toEqual({
      aspect: "1:1",
      x: 4375,
      y: 0,
      width: 5625,
      height: 10000,
    });
  });

  test("zoom shrinks the window around its centre, within 1 to MAX_ZOOM", () => {
    const pixels = { width: 2000, height: 2000 };
    expect(cropAt("1:1", pixels, { zoom: 2 })).toEqual({ aspect: "1:1", x: 2500, y: 2500, width: 5000, height: 5000 });
    expect(cropAt("1:1", pixels, { zoom: 99 })).toMatchObject({ width: 2000, height: 2000 });
    expect(cropAt("1:1", pixels, { zoom: 0 })).toMatchObject({ width: 10000 });
    const zoomed = cropAt("1:1", pixels, { zoom: 2.5 });
    if (zoomed !== undefined) expect(zoomOf(zoomed, pixels)).toBeCloseTo(2.5, 3);
  });

  test("a size that is not whole positive pixels, or a centre that is not a number, is handled", () => {
    expect(cropAt("1:1", { width: Number.NaN, height: 100 })).toBeUndefined();
    expect(cropAt("1:1", { width: 0, height: 100 })).toBeUndefined();
    expect(cropAt("1:1", { width: -4, height: 6 })).toBeUndefined();
    expect(cropAt("1:1", { width: 100, height: 100 }, { x: Number.NaN, zoom: Number.NaN })).toEqual({
      aspect: "1:1",
      x: 0,
      y: 0,
      width: 10000,
      height: 10000,
    });
  });
});

describe("aspectFor", () => {
  test("a card's crop shape follows its cells", () => {
    expect([
      aspectFor({ w: 2, h: 1 }),
      aspectFor({ w: 1, h: 2 }),
      aspectFor({ w: 3, h: 2 }),
      aspectFor({ w: 5, h: 2 }),
    ]).toEqual(["2:1", "1:2", "1:1", "2:1"]);
  });
});
