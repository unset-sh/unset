import { expect, test } from "bun:test";
import { createLimit } from "./limit.ts";

test("a key gets its calls per window, other keys their own, and the next window starts afresh", () => {
  let now = 0;
  const limit = createLimit(2, () => now);
  expect([limit("a"), limit("a"), limit("a"), limit("b")]).toEqual([true, true, false, true]);
  now = 59_999;
  expect(limit("a")).toBe(false);
  now = 60_000;
  expect(limit("a")).toBe(true);
});

test("a named window holds its calls until it ends", () => {
  let now = 0;
  const hourly = createLimit(1, () => now, 3_600_000);
  expect([hourly("a"), hourly("a")]).toEqual([true, false]);
  now = 3_599_999;
  expect(hourly("a")).toBe(false);
  now = 3_600_000;
  expect(hourly("a")).toBe(true);
});

test("a full window makes room for a new key by dropping the oldest, never refusing the newcomer", () => {
  const limit = createLimit(1, () => 0);
  for (let at = 0; at < 100_000; at++) limit(`forged-${at}`);
  expect(limit("real")).toBe(true);
  expect(limit("real")).toBe(false);
  expect(limit("another")).toBe(true);
});
