import { expect, test } from "vitest";
import { graphemeCount, profileFieldProblem, withinProfileLimit } from "./profile-limits.ts";

test("graphemes_count_what_a_member_sees", () => {
  expect(graphemeCount("")).toBe(0);
  expect(graphemeCount("abc")).toBe(3);
  expect(graphemeCount("é")).toBe(1);
  expect(graphemeCount("👨‍👩‍👧‍👦")).toBe(1);
});

test("a_text_must_fit_both_limits", () => {
  expect(withinProfileLimit("displayName", "a".repeat(64))).toBe(true);
  expect(withinProfileLimit("displayName", "a".repeat(65))).toBe(false);
  expect(withinProfileLimit("description", "a".repeat(256))).toBe(true);
  expect(withinProfileLimit("description", "a".repeat(257))).toBe(false);
  // One family emoji is one grapheme but 11 code units: 64 of them fit the grapheme limit and break the 640-unit one.
  expect(withinProfileLimit("displayName", "👨‍👩‍👧‍👦".repeat(64))).toBe(false);
  expect(withinProfileLimit("displayName", "👨‍👩‍👧‍👦".repeat(58))).toBe(true);
});

test("a_refused_field_is_named_with_its_limit", () => {
  expect(profileFieldProblem("displayName", true)).toBe("Display name is too long. Use up to 64 characters.");
  expect(profileFieldProblem("description", true)).toContain("256 characters");
  expect(profileFieldProblem("description", false)).toMatch(/^Description has characters/);
});
