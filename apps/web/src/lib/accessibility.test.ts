import { expect, test } from "vitest";
import { accessOf, accessWords, NO_ACCESS_CHOICES } from "./accessibility.ts";

test("the cookie's words round-trip", () => {
  const access = {
    reduceMotion: true,
    textSize: "text-larger",
    moreContrast: true,
    readAloud: true,
    hideCounts: true,
  } as const;
  expect(accessWords(access)).toEqual(["reduce-motion", "text-larger", "more-contrast", "read-aloud", "hide-counts"]);
  expect(accessOf(accessWords(access).join("."))).toEqual(access);
});

test("no cookie, an empty one or an unknown word is no choice", () => {
  expect(accessOf(undefined)).toEqual(NO_ACCESS_CHOICES);
  expect(accessOf("")).toEqual(NO_ACCESS_CHOICES);
  expect(accessOf("reduce-motion.evil")).toEqual(NO_ACCESS_CHOICES);
  expect(accessWords(NO_ACCESS_CHOICES)).toEqual([]);
});
