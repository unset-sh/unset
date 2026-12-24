import { expect, test } from "vitest";
import { againIn } from "./again-in.ts";

test("a wait is told in words, never as shorter than it is", () => {
  expect([1, 59, 60, 61, 3_540, 3_541, 3_600, 3_601, 43_200].map(againIn)).toEqual([
    "in 1 minute",
    "in 1 minute",
    "in 1 minute",
    "in 2 minutes",
    "in 59 minutes",
    "in 1 hour",
    "in 1 hour",
    "in 2 hours",
    "in 12 hours",
  ]);
});
