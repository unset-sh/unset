import { describe, expect, test } from "bun:test";
import { acceptedCrop, ASPECTS, type Crop } from "./crop.ts";
import { sh } from "./index.ts";

describe("acceptedCrop", () => {
  const PIXELS = { width: 1920, height: 1080 };

  test("the aspects are the lexicon's", () => {
    const aspects: readonly sh.unset.embed.defs.Crop["aspect"][] = Object.keys(ASPECTS) as (keyof typeof ASPECTS)[];
    const parsed = aspects.map(
      (aspect) => sh.unset.embed.defs.crop.$safeParse({ aspect, x: 0, y: 0, width: 1, height: 1 }).success,
    );
    expect(parsed).toEqual(aspects.map(() => true));
  });

  test("a window exact to the pixel, or one pixel off, holds", () => {
    const square: Crop = { aspect: "1:1", x: 2188, y: 0, width: 5625, height: 10000 };
    expect(acceptedCrop(PIXELS, square)).toBe(square);
    // 5630 parts of 1920 px is 1080.96 px against 1080: within a pixel.
    const near: Crop = { aspect: "1:1", x: 0, y: 0, width: 5630, height: 10000 };
    expect(acceptedCrop(PIXELS, near)).toBe(near);
  });

  test("a window off by more than a pixel, off the picture, or of no known aspect is the full frame", () => {
    expect(acceptedCrop(PIXELS, { aspect: "1:1", x: 0, y: 0, width: 10000, height: 10000 })).toBeUndefined();
    expect(acceptedCrop(PIXELS, { aspect: "1:1", x: 0, y: 0, width: 5640, height: 10000 })).toBeUndefined();
    expect(acceptedCrop(PIXELS, { aspect: "1:1", x: 5000, y: 0, width: 5625, height: 10000 })).toBeUndefined();
    expect(acceptedCrop({ width: 0, height: 10 }, { aspect: "1:1", x: 0, y: 0, width: 1, height: 1 })).toBeUndefined();
    const odd = { aspect: "constructor", x: 0, y: 0, width: 1, height: 1 } as unknown as Crop;
    expect(acceptedCrop(PIXELS, odd)).toBeUndefined();
  });
});
