import { expect, test } from "bun:test";
import {
  allowedOn,
  audienceIncludes,
  cardVisibility,
  narrows,
  SHARED_VISIBILITIES,
  type Visibility,
} from "./visibility.ts";

const levels = ["public", "signed-in", "followers", "friends", "chosen", "only-me"] as const;
// Each row lists the complete content entitlement, independently of relationship membership.
const readable = [
  ["public"],
  ["public", "signed-in"],
  ["public", "signed-in", "followers"],
  ["public", "signed-in", "followers", "friends"],
  ["public", "signed-in", "followers", "friends", "chosen"],
  [...levels],
];

test("every audience inherits lower content, never higher content", () => {
  for (const [index, viewer] of levels.entries()) {
    const row = readable[index];
    if (row === undefined) throw new Error(`Missing entitlement row for ${viewer}`);
    for (const content of levels) expect(audienceIncludes(viewer, content)).toBe(row.includes(content));
  }
});

test("the stricter page or card bounds access for the entire matrix", () => {
  for (const [pageIndex, page] of levels.entries()) {
    for (const [cardIndex, card] of levels.entries()) {
      const expected = levels[Math.max(pageIndex, cardIndex)];
      if (expected === undefined) throw new Error("Missing audience matrix entry");
      expect(cardVisibility(page, card)).toBe(expected);
      expect(allowedOn(page, card)).toBe(cardIndex >= pageIndex);
      expect(narrows(page, card)).toBe(cardIndex > pageIndex);
    }
    expect(cardVisibility(page, undefined)).toBe(page);
    expect(allowedOn(page, null)).toBe(true);
  }
});

test("owner-only is the only-me alias without making a change a narrowing", () => {
  expect(narrows("owner-only", "only-me")).toBe(false);
  expect(narrows("only-me", "owner-only")).toBe(false);
  for (const level of levels) {
    expect(audienceIncludes("owner-only", level)).toBe(true);
    expect(audienceIncludes(level, "owner-only")).toBe(level === "only-me");
    expect(allowedOn(level, "owner-only")).toBe(true);
  }
  expect(cardVisibility("owner-only", "public")).toBe("owner-only");
});

test("unknown levels never confer audience access or permit a wider card", () => {
  for (const invalid of ["", "future", "constructor", "toString", "__proto__"]) {
    expect(audienceIncludes(invalid, "public")).toBe(false);
    expect(audienceIncludes("only-me", invalid)).toBe(false);
    expect(allowedOn("public", invalid)).toBe(false);
    expect(allowedOn(invalid, "public")).toBe(false);
    expect(allowedOn(invalid, "only-me")).toBe(true);
    expect(cardVisibility("public", invalid)).toBe("owner-only");
    expect(cardVisibility(invalid as Visibility, "public")).toBe("owner-only");
  }
  for (const invalid of [null, false, 0, {}]) expect(cardVisibility("public", invalid)).toBe("owner-only");
});

test("a page is shared with someone at every level but the two that are its owner's alone", () => {
  expect([...SHARED_VISIBILITIES].sort()).toEqual(["chosen", "followers", "friends", "public", "signed-in"]);
});
