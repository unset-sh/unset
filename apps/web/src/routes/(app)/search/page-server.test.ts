import { beforeEach, describe, expect, test, vi } from "vitest";
import { load } from "./+page.server.ts";
const { searchCapabilities, searchWeb } = vi.hoisted(() => ({ searchCapabilities: vi.fn(), searchWeb: vi.fn() }));
vi.mock("#lib/server/search.ts", async (original) => ({
  ...(await original<typeof import("#lib/server/search.ts")>()),
  searchCapabilities,
  searchWeb,
}));
vi.mock("#lib/server/compose.ts", () => ({ services: vi.fn() }));
vi.mock("$app/paths", () => ({ resolve: (route: string) => route.replace("/(app)", "") }));
const filterCaps = {
  languages: ["en", "fr"],
  freshness: ["anytime", "day", "month", "year"],
  safeSearch: [0, 1, 2],
  defaultSafeSearch: 1,
  engines: [
    {
      name: "brave",
      categories: ["web", "news"],
      languages: ["en", "fr"],
      language: true,
      freshness: true,
      safeSearch: true,
    },
  ],
};
const nativePath = "/image?url=https://media.example/photo.png&h=" + "a".repeat(64);
const result = {
  title: "Garden",
  url: "https://garden.example/",
  imageUrl: "https://media.example/photo.png",
  snippet: "",
  engines: ["brave.images"],
  thumbnailProxy: nativePath,
  previewProxy: nativePath,
};
const event = (
  query = "q=garden&category=images&page=2&language=default&freshness=anytime&safeSearch=1",
  member = true,
) =>
  ({
    url: new URL("https://unset.example/search?" + query),
    locals: { member: member ? { token: "synthetic-session" } : undefined, deadline: AbortSignal.timeout(5000) },
    cookies: {},
  }) as Parameters<typeof load>[0];

describe("search page load", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchCapabilities.mockResolvedValue({
      ok: true,
      ...filterCaps,
      categories: ["web", "images", "videos", "news"],
      media: true,
    });
    searchWeb.mockResolvedValue({ ok: true, results: [result], partial: true });
  });
  test("does not call search for anonymous, unsupported or empty requests", async () => {
    await load(event("q=garden", false));
    expect(searchCapabilities).not.toHaveBeenCalled();
    const unsupported = await load(event("q=garden&category=music"));
    expect(unsupported).toMatchObject({ unavailableCategory: true, results: null, error: null });
    await load(event("q="));
    expect(searchWeb).not.toHaveBeenCalled();
  });
  test("empty capabilities is recoverable provider failure rather than unavailable category", async () => {
    searchCapabilities.mockResolvedValue({ ok: true, ...filterCaps, categories: [], media: false });
    expect(await load(event())).toMatchObject({ unavailableCategory: false, results: null, error: expect.any(String) });
    expect(searchWeb).not.toHaveBeenCalled();
  });
  test("preserves partial results and maps signed media only while enabled", async () => {
    for (const media of [true, false]) {
      searchCapabilities.mockResolvedValue({ ok: true, ...filterCaps, categories: ["images"], media });
      const found = await load(event());
      expect(found).toMatchObject({
        query: "garden",
        page: 2,
        category: "images",
        partial: true,
        mediaAvailable: media,
        error: null,
      });
      expect(found?.results?.[0]).toMatchObject({ imageUrl: result.imageUrl, url: result.url });
      if (media)
        expect(found?.results?.[0]?.thumbnailPath).toBe("/search/media?" + new URLSearchParams({ path: nativePath }));
      else {
        expect(found?.results?.[0]).not.toHaveProperty("thumbnailPath");
        expect(found?.results?.[0]).not.toHaveProperty("previewPath");
      }
      expect(found?.results?.[0]).not.toHaveProperty("thumbnailProxy");
    }
  });
  test("canonicalizes omitted options before search and preserves explicit zero", async () => {
    await expect(load(event("q=garden&safeSearch=0"))).rejects.toMatchObject({
      status: 307,
      location: "/search?q=garden&category=web&page=1&language=default&freshness=anytime&safeSearch=0",
    });
    expect(searchWeb).not.toHaveBeenCalled();
    await load(event("q=garden&category=news&page=3&language=fr&freshness=month&safeSearch=0"));
    expect(searchWeb).toHaveBeenCalledTimes(1);
    expect(searchWeb.mock.calls[0]?.slice(3)).toEqual([
      "garden",
      3,
      "news",
      { language: "fr", freshness: "month", safeSearch: 0 },
    ]);
  });
  test("invalid filters produce a recoverable filter error without provider call", async () => {
    expect(await load(event("q=garden&safeSearch=off"))).toMatchObject({
      results: null,
      error: null,
      filterError: expect.any(String),
    });
    expect(searchWeb).not.toHaveBeenCalled();
  });
  test("unavailable date or category retains Strict and language for recovery", async () => {
    for (const category of ["images", "music"]) {
      const found = await load(event(`q=garden&category=${category}&page=1&language=fr&freshness=month&safeSearch=2`));
      expect(found).toMatchObject({ filters: { language: "fr", freshness: "month", safeSearch: 2 }, results: null });
      if (category === "images") expect(found?.filterError).toEqual(expect.any(String));
      else expect(found?.unavailableCategory).toBe(true);
    }
    expect(searchWeb).not.toHaveBeenCalled();
  });
});
