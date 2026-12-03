import { describe, expect, test } from "vitest";
import { cellPitch, pastThreshold, snapped, stepsFor } from "./drag.ts";

describe("pastThreshold", () => {
  test("a press becomes a drag once it has travelled four pixels in any direction", () => {
    expect(pastThreshold(3, 0)).toBe(false);
    expect(pastThreshold(2, 2)).toBe(false);
    expect(pastThreshold(0, -4)).toBe(true);
    expect(pastThreshold(3, 3)).toBe(true);
  });
});

describe("cellPitch", () => {
  test("is a cell and a gap: five 120px columns with 16px gaps make a 664px board", () => {
    expect(cellPitch(664, 5, 16, 16)).toEqual({ x: 136, y: 136 });
  });

  test("rows are as tall as a column is wide, with their own gap", () => {
    expect(cellPitch(500, 2, 12, 20)).toEqual({ x: 256, y: 264 });
  });
});

describe("snapped", () => {
  test("counts the nearest whole cells, half a cell alike either way, and never answers -0", () => {
    expect(snapped(67, 136)).toBe(0);
    expect(snapped(68, 136)).toBe(1);
    expect(snapped(-68, 136)).toBe(-1);
    expect(snapped(-67, 136)).toBe(0);
    expect(snapped(-210, 136)).toBe(-2);
    expect(Object.is(snapped(-10, 136), 0)).toBe(true);
  });
});

describe("stepsFor", () => {
  test("goes across first, then up or down, one cell at a time", () => {
    expect(stepsFor(0, 0)).toEqual([]);
    expect(stepsFor(2, -1)).toEqual(["right", "right", "up"]);
    expect(stepsFor(-1, 2)).toEqual(["left", "down", "down"]);
  });
});
