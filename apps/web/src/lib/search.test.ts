import { describe, expect, test } from "vitest";
import { NEUTRAL_SEARCH_FILTERS, searchParams } from "./search.ts";
describe("search URLs", () => {
  test("paging and category links preserve every effective option", () => {
    const filters = { language: "fr", freshness: "year", safeSearch: 0 } as const;
    for (const [category, page] of [
      ["news", 3],
      ["images", 1],
    ] as const)
      expect(Object.fromEntries(searchParams('日本 + "a&b"', category, page, filters))).toEqual({
        q: '日本 + "a&b"',
        category,
        page: String(page),
        language: "fr",
        freshness: "year",
        safeSearch: "0",
      });
  });
  test("neutral chips and clear filters remain explicit so saved values cannot reappear", () => {
    expect(Object.fromEntries(searchParams("garden", "web", 1, NEUTRAL_SEARCH_FILTERS))).toEqual({
      q: "garden",
      category: "web",
      page: "1",
      language: "default",
      freshness: "anytime",
      safeSearch: "1",
    });
  });
});
