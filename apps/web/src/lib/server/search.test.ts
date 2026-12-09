import { describe, expect, test, vi } from "vitest";
import { categoryOf, pageOf, queryOf, filtersOf } from "./search.ts";

vi.mock("#lib/server/compose.ts", () => ({ services: vi.fn() }));
const url = (query: string) => new URL(`https://unset.example/search?${query}`);

describe("search URL state", () => {
  test("decodes Unicode and reserved characters, trimming only edges", () => {
    expect(queryOf(url(new URLSearchParams({ q: ' 日本 + "a&b" ' }).toString()))).toBe('日本 + "a&b"');
    expect(queryOf(url("q=" + "x".repeat(256)))).toHaveLength(256);
    expect(queryOf(url("q=a%00b%0Ac"))).toBe("a b c");
    for (const query of ["", "q=", "q=%00", "q=%00%1F", "q=%20%20", "q=" + "x".repeat(257)])
      expect(queryOf(url(query))).toBeNull();
  });
  test("bounds paging before the request", () => {
    for (const value of ["", "0", "-1", "1.5", "NaN", "101", "1e2", "01", "9999999999"])
      expect(pageOf(url(new URLSearchParams({ page: value }).toString()))).toBe(1);
    expect(pageOf(url("q=x"))).toBe(1);
    expect(pageOf(url("page=3"))).toBe(3);
    expect(pageOf(url("page=100"))).toBe(100);
  });
  test("unknown categories retain their identity rather than silently becoming Web", () => {
    expect(categoryOf(url("q=x"))).toBe("web");
    expect(categoryOf(url("category=images"))).toBe("images");
    expect(categoryOf(url("category=unknown"))).toBe("unknown");
  });
});

describe("search filters", () => {
  const caps = {
    categories: ["web", "images"],
    media: false,
    languages: ["en", "fr"],
    freshness: ["anytime", "day", "week", "month", "year"],
    safeSearch: [0, 1, 2],
    defaultSafeSearch: 2,
    engines: [
      {
        name: "brave",
        defaultEnabled: true,
        available: true,
        paging: true,
        categories: ["web"],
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
    ],
  } satisfies import("#lib/search.ts").SearchCapabilities;
  test("omitted SafeSearch uses the configured default and explicit zero survives", () => {
    expect(filtersOf(url(""), caps, "web")).toEqual({
      ok: true,
      filters: { language: "default", freshness: "anytime", safeSearch: 2 },
    });
    expect(filtersOf(url("language=fr&freshness=month&safeSearch=0"), caps, "web")).toEqual({
      ok: true,
      filters: { language: "fr", freshness: "month", safeSearch: 0 },
    });
  });
  test("sources are validated against the category and all selection uses provider defaults", () => {
    expect(filtersOf(url("engines=&engines=brave"), caps, "web")).toMatchObject({
      ok: true,
      filters: { engines: ["brave"] },
    });
    expect(filtersOf(url("engines=&engines=brave&engines=wikipedia"), caps, "web").filters.engines).toEqual([
      "brave",
      "wikipedia",
    ]);
    for (const query of ["engines=", "engines=missing", "engines=brave&engines=brave"])
      expect(filtersOf(url(query), caps, "web").ok).toBe(false);
    expect(filtersOf(url("engines=brave"), caps, "images").ok).toBe(false);
    expect(filtersOf(url("engines=wikipedia&freshness=week"), caps, "web")).toMatchObject({
      ok: false,
      filters: { engines: ["wikipedia"] },
    });
    expect(filtersOf(url("engines=brave&freshness=week"), caps, "web").ok).toBe(true);
  });
  test("week is accepted only when the provider advertises it for a supported category", () => {
    expect(filtersOf(url("freshness=week"), caps, "web")).toEqual({
      ok: true,
      filters: { language: "default", freshness: "week", safeSearch: 2 },
    });
    expect(filtersOf(url("freshness=week"), { ...caps, freshness: ["anytime", "day"] }, "web").ok).toBe(false);
    expect(filtersOf(url("freshness=week"), caps, "images").ok).toBe(false);
  });
  test("malformed duplicate and unsupported filters never silently fall back", () => {
    for (const query of [
      "safeSearch=",
      "safeSearch=00",
      "safeSearch=3",
      "safeSearch=2&safeSearch=0",
      "language=zz",
      "freshness=fortnight",
    ])
      expect(filtersOf(url(query), caps, "web").ok).toBe(false);
    expect(filtersOf(url("freshness=day"), caps, "images").ok).toBe(false);
  });
});
