import { expect, test } from "vitest";
import { keepLoaded } from "./kept.ts";

type Page = { profile: { did: string } | null; cards: { id: number }[] | null; asPublic: boolean };
const good: Page = { profile: { did: "did:plc:a" }, cards: [{ id: 1 }], asPublic: false };
const failed: Page = { profile: { did: "did:plc:a" }, cards: null, asPublic: false };

test("a first load that fails draws no editor", () => {
  expect(keepLoaded<Page>()(failed)).toBeNull();
});

test("a reload that fails after the editor opened keeps the last page, so drafts stay", () => {
  const shown = keepLoaded<Page>();
  expect(shown(good)).toBe(good);
  expect(shown(failed)).toBe(good);
  expect(shown({ ...failed, profile: null })).toBe(good);
});

test("a failed public view is not answered with the editor", () => {
  const shown = keepLoaded<Page>();
  shown(good);
  expect(shown({ ...failed, asPublic: true })).toBeNull();
});
