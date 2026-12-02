import { describe, expect, test } from "vitest";
import { acceptedCrop, cropAt } from "./crop.ts";

describe("cropAt", () => {
  test("every aspect has an exact window on any stored size, and the API's rule accepts it", () => {
    for (const pixels of [
      { width: 2560, height: 1707 },
      { width: 1709, height: 2560 },
      { width: 2557, height: 2551 },
      { width: 1, height: 2560 },
      { width: 2560, height: 2560 },
    ]) {
      for (const aspect of ["1:1", "2:1", "1:2"] as const) {
        const crop = cropAt(aspect, pixels);
        expect(crop).toBeDefined();
        if (crop !== undefined) expect(acceptedCrop(pixels, crop)).toBe(crop);
      }
    }
  });

  test("the window is the largest that fits, centred, and stays inside when moved past an edge", () => {
    const pixels = { width: 1920, height: 1080 };
    expect(cropAt("1:1", pixels)).toEqual({ aspect: "1:1", x: 2188, y: 0, width: 5625, height: 10000 });
    expect(cropAt("2:1", pixels)).toEqual({ aspect: "2:1", x: 1, y: 556, width: 9999, height: 8888 });
    expect(cropAt("1:1", pixels, 99999, -5)).toEqual({ aspect: "1:1", x: 4375, y: 0, width: 5625, height: 10000 });
  });
});

describe("acceptedCrop", () => {
  test("a window of the wrong proportion or off the picture is the whole picture", () => {
    const pixels = { width: 1920, height: 1080 };
    expect(acceptedCrop(pixels, { aspect: "1:1", x: 0, y: 0, width: 10000, height: 10000 })).toBeUndefined();
    expect(acceptedCrop(pixels, { aspect: "1:1", x: 5000, y: 0, width: 5625, height: 10000 })).toBeUndefined();
    expect(acceptedCrop({ width: 0, height: 0 }, { aspect: "1:1", x: 0, y: 0, width: 1, height: 1 })).toBeUndefined();
  });
});
