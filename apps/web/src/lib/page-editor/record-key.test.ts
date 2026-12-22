import { expect, test, vi } from "vitest";
import { newCardKey } from "./record-key.ts";

test("every key is a TID, later than the one before even within one millisecond", () => {
  vi.useFakeTimers({ now: new Date("2026-12-22T00:00:00.000Z") });
  const keys = Array.from({ length: 100 }, newCardKey);
  vi.useRealTimers();
  // The syntax atproto.com/specs/tid gives.
  for (const key of keys) expect(key).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/);
  expect(new Set(keys).size).toBe(100);
  expect([...keys].sort()).toEqual(keys);
});

test("a key holds the time it was made", () => {
  vi.useFakeTimers({ now: new Date("2030-01-01T00:00:00.000Z") });
  const time = [...newCardKey().slice(0, 11)].reduce(
    (value, letter) => value * 32 + "234567abcdefghijklmnopqrstuvwxyz".indexOf(letter),
    0,
  );
  vi.useRealTimers();
  expect(time / 1000).toBe(Date.parse("2030-01-01T00:00:00.000Z"));
});
