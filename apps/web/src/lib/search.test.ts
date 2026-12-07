import { describe, expect, test } from "vitest";
import { NEUTRAL_SEARCH_FILTERS, searchEngineLabel, searchParams, searchCategoryFilters } from "./search.ts";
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

test("native week filters preserve manually written source syntax without rewriting it", () => {
  const query = 'manual filetype:pdf site:example.org "exact phrase"';
  const params = searchParams(query, "web", 2, { ...NEUTRAL_SEARCH_FILTERS, freshness: "week" });
  expect(params.get("q")).toBe(query);
  expect(params.get("freshness")).toBe("week");
  expect(params.get("page")).toBe("2");
  expect(searchParams(query, "web", 1, NEUTRAL_SEARCH_FILTERS).get("q")).toBe(query);
});

test("source selections survive page links and only compatible sources follow category changes", () => {
  const caps: import("./search.ts").SearchCapabilities = {
    categories: ["web", "images", "news"],
    media: false,
    languages: ["en"],
    freshness: ["anytime"],
    safeSearch: [1],
    defaultSafeSearch: 1,
    engines: [
      {
        name: "brave",
        defaultEnabled: true,
        available: true,
        paging: true,
        categories: ["web", "news"],
        languages: ["en"],
        language: true,
        freshness: true,
        safeSearch: true,
      },
      {
        name: "wikipedia",
        defaultEnabled: true,
        available: true,
        paging: false,
        categories: ["web"],
        languages: ["en"],
        language: true,
        freshness: false,
        safeSearch: false,
      },
      {
        name: "duckduckgo images",
        defaultEnabled: true,
        available: true,
        paging: true,
        categories: ["images"],
        languages: ["en"],
        language: true,
        freshness: false,
        safeSearch: true,
      },
    ],
  };
  const filters = { ...NEUTRAL_SEARCH_FILTERS, engines: ["brave", "wikipedia"] };
  const query = "!wikipedia :fr Paris";
  const params = searchParams(query, "web", 3, filters);
  expect(params.get("q")).toBe(query);
  expect(params.getAll("engines")).toEqual(["brave", "wikipedia"]);
  expect(searchCategoryFilters(filters, "news", caps).engines).toEqual(["brave"]);
  expect(searchCategoryFilters(filters, "news", caps, ["brave", "wikipedia"])).not.toHaveProperty("engines");
  expect(searchCategoryFilters(filters, "images", caps)).not.toHaveProperty("engines");
  expect(searchParams(query, "web", 1, NEUTRAL_SEARCH_FILTERS).has("engines")).toBe(false);
  expect(searchParams(query, "web", 1, { ...NEUTRAL_SEARCH_FILTERS, engines: [] }).getAll("engines")).toEqual([""]);
});

test("engine names read as labels", () => {
  expect(searchEngineLabel("google cse")).toBe("Google CSE");
  expect(searchEngineLabel("brave.news")).toBe("Brave News");
  expect(searchEngineLabel("stackoverflow")).toBe("Stack Overflow");
  expect(searchEngineLabel("wikicommons.images")).toBe("Wikimedia Commons Images");
  expect(searchEngineLabel("constructor")).toBe("Constructor");
  expect(searchEngineLabel("__proto__")).toBe("Proto");
});
