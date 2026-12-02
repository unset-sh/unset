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
