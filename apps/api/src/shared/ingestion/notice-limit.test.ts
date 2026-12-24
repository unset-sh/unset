import { expect, test } from "bun:test";
import { createNoticeLimit } from "./notice-limit.ts";

test("a space has its few at once, and one more each minute", () => {
  let now = 0;
  const limit = createNoticeLimit(() => now);
  const taken = (space: string, times: number) =>
    Array.from({ length: times }, () => limit(space)).filter(Boolean).length;
  expect(taken("a", 20)).toBe(5);
  expect(taken("b", 20)).toBe(5);
  now += 60_000;
  expect(taken("a", 20)).toBe(1);
  now += 60 * 60_000;
  expect(taken("a", 20)).toBe(5);
});

test("all spaces together have a ceiling, and one that is over its own spends none of it", () => {
  let now = 0;
  const limit = createNoticeLimit(() => now);
  for (let i = 0; i < 10_000; i += 1) limit("loud");
  const spaces = Array.from({ length: 1_000 }, (_, i) => limit(`space ${i}`)).filter(Boolean).length;
  expect(spaces).toBe(300 - 5);
  now += 1_000;
  expect(Array.from({ length: 1_000 }, (_, i) => limit(`later ${i}`)).filter(Boolean).length).toBe(10);
});
