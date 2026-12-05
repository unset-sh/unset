import { describe, expect, test, vi } from "vitest";
import { categoryOf, pageOf, queryOf } from "./search.ts";

vi.mock("#lib/server/compose.ts", () => ({ services: vi.fn() }));
const url = (query: string) => new URL(`https://unset.example/search?${query}`);

describe("search URL state", () => {
  test("decodes Unicode and reserved characters, trimming only edges", () => {
    expect(queryOf(url(new URLSearchParams({ q: ' 日本 + "a&b" ' }).toString()))).toBe('日本 + "a&b"');
    expect(queryOf(url("q=" + "x".repeat(256)))).toHaveLength(256);
    for (const query of ["", "q=", "q=%20%20", "q=" + "x".repeat(257)]) expect(queryOf(url(query))).toBeNull();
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
