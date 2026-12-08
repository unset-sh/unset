import { beforeEach, describe, expect, test, vi } from "vitest";
import { load } from "./+page.server.ts";
const { searchCapabilities, searchWeb, searchPreferences } = vi.hoisted(() => ({
  searchCapabilities: vi.fn(),
  searchWeb: vi.fn(),
  searchPreferences: vi.fn(),
}));
vi.mock("#lib/server/search.ts", async (original) => ({
  ...(await original<typeof import("#lib/server/search.ts")>()),
  searchCapabilities,
  searchWeb,
  searchPreferences,
}));
vi.mock("#lib/server/compose.ts", () => ({ services: vi.fn() }));
vi.mock("$app/paths", () => ({ resolve: (route: string) => route.replace("/(app)", "") }));
const filterCaps = {
  languages: ["en", "fr"],
  freshness: ["anytime", "day", "week", "month", "year"],
  safeSearch: [0, 1, 2],
  defaultSafeSearch: 1,
  engines: [
    {
      name: "brave",
      defaultEnabled: true,
      available: true,
      paging: true,
      categories: ["web", "news"],
      languages: ["en", "fr"],
      language: true,
      freshness: true,
      safeSearch: true,
    },
    {
      name: "duckduckgo images",
      categories: ["images", "videos"],
      languages: ["en", "fr"],
      language: true,
      freshness: false,
      safeSearch: true,
      defaultEnabled: true,
      available: true,
      paging: true,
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
    searchPreferences.mockResolvedValue({
      ok: true,
      preferences: {
        searchCategory: "web",
        searchLanguage: "default",
        searchFreshness: "anytime",
        searchSafeSearch: 1,
        searchEnabledEngines: [],
        searchDisabledEngines: [],
      },
    });
    searchCapabilities.mockResolvedValue({
      ok: true,
      ...filterCaps,
      categories: ["web", "images", "videos", "news"],
      media: true,
    });
    searchWeb.mockResolvedValue({ ok: true, results: [result], partial: true });
  });
  test("asks for preferences and capabilities together", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const prefs = await searchPreferences();
    searchPreferences.mockImplementationOnce(async () => (await held, prefs));
    const loading = load(event("q=garden"));
    await Promise.resolve();
    expect(searchCapabilities).toHaveBeenCalled();
    release();
    await Promise.resolve(loading).catch(() => undefined);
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
  test("proxied pictures come first and show even when other sites' pictures never do", async () => {
    searchPreferences.mockResolvedValue({
      ok: true,
      preferences: {
        searchCategory: "web",
        searchLanguage: "default",
        searchFreshness: "anytime",
        searchSafeSearch: 1,
        searchEnabledEngines: [],
        searchDisabledEngines: [],
        externalContent: "never",
      },
    });
    const thumbnailPicture = "/_picture/abc/" + "s".repeat(43);
    searchWeb.mockResolvedValue({
      ok: true,
      results: [{ ...result, thumbnailPicture, previewPicture: "//evil.example/x" }],
      partial: false,
    });
    const found = await load(event());
    expect(found?.results?.[0]?.thumbnailPath).toBe(thumbnailPicture);
    expect(found?.results?.[0]?.previewPath).toBe("/search/media?" + new URLSearchParams({ path: nativePath }));
    expect(found?.results?.[0]).not.toHaveProperty("thumbnailPicture");
    expect(found?.results?.[0]).not.toHaveProperty("previewRemote");
  });
  test("canonicalizes omitted options before search and preserves explicit zero", async () => {
    await expect(load(event("q=garden&safeSearch=0"))).rejects.toMatchObject({
      status: 307,
      location: "/search?q=garden&category=web&page=1&language=default&freshness=anytime&safeSearch=0&engines=brave",
    });
    expect(searchWeb).not.toHaveBeenCalled();
    await load(event("q=garden&category=news&page=3&language=fr&freshness=month&safeSearch=0"));
    expect(searchWeb).toHaveBeenCalledTimes(1);
    expect(searchWeb.mock.calls[0]?.slice(3)).toEqual([
      "garden",
      3,
      "news",
      { language: "fr", freshness: "month", safeSearch: 0, engines: ["brave"] },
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
  test("saved defaults win over instance values while explicit URL values win over saved", async () => {
    searchPreferences.mockResolvedValue({
      ok: true,
      preferences: {
        searchCategory: "news",
        searchLanguage: "fr",
        searchFreshness: "month",
        searchSafeSearch: 2,
        searchEnabledEngines: [],
        searchDisabledEngines: [],
      },
    });
    await expect(load(event("q=garden"))).rejects.toMatchObject({
      status: 307,
      location: "/search?q=garden&category=news&page=1&language=fr&freshness=month&safeSearch=2&engines=brave",
    });
    expect(searchWeb).not.toHaveBeenCalled();
    const explicit = await load(event("q=garden&category=web&page=1&language=default&freshness=anytime&safeSearch=0"));
    expect(explicit).toMatchObject({
      category: "web",
      filters: { language: "default", freshness: "anytime", safeSearch: 0 },
      savedFilters: { language: "fr", freshness: "month", safeSearch: 2 },
    });
  });
  test("preference failures block retrieval even for a complete explicit URL", async () => {
    searchPreferences.mockResolvedValue({ ok: false, code: "privacy.unavailable" });
    expect(await load(event())).toMatchObject({
      results: null,
      searchReady: false,
      error: expect.stringContaining("settings could not be loaded"),
    });
    expect(searchWeb).not.toHaveBeenCalled();
  });
  test("capability outage cannot submit unresolved defaults and recovery keeps saved Strict", async () => {
    searchPreferences.mockResolvedValue({
      ok: true,
      preferences: {
        searchCategory: "web",
        searchLanguage: "fr",
        searchFreshness: "month",
        searchSafeSearch: 2,
        searchEnabledEngines: [],
        searchDisabledEngines: [],
      },
    });
    searchCapabilities.mockResolvedValueOnce({ ok: false, code: "search.unavailable" });
    expect(await load(event("q=garden"))).toMatchObject({ searchReady: false, results: null });
    expect(searchWeb).not.toHaveBeenCalled();
    await expect(load(event("q=garden"))).rejects.toMatchObject({
      status: 307,
      location: expect.stringContaining("safeSearch=2"),
    });
    expect(await load(event("q=garden&category=web&page=1&language=fr&freshness=month&safeSearch=2"))).toMatchObject({
      searchReady: true,
      filters: { safeSearch: 2 },
    });
  });
  test("saved source opt-outs never broaden silently and explicit sources override them for one search", async () => {
    searchPreferences.mockResolvedValue({
      ok: true,
      preferences: {
        searchCategory: "web",
        searchLanguage: "default",
        searchFreshness: "anytime",
        searchSafeSearch: 1,
        searchEnabledEngines: [],
        searchDisabledEngines: ["brave"],
      },
    });
    const base = "q=%21wikipedia+%3Afr+Paris&category=web&page=1&language=default&freshness=anytime&safeSearch=1";
    expect(await load(event(base))).toMatchObject({
      results: null,
      searchReady: false,
      filters: { engines: [] },
      filterError: expect.any(String),
    });
    expect(searchWeb).not.toHaveBeenCalled();
    expect(await load(event(base + "&engines=brave"))).toMatchObject({
      query: "!wikipedia :fr Paris",
      searchReady: true,
      filters: { engines: ["brave"] },
    });
    expect(searchWeb.mock.calls[0]?.[3]).toBe("!wikipedia :fr Paris");
  });
  test("loads pictures from their sites only as the member chose, and only when the proxy cannot", async () => {
    searchCapabilities.mockResolvedValue({ ok: true, ...filterCaps, categories: ["images"], media: false });
    searchWeb.mockResolvedValue({
      ok: true,
      results: [
        { ...result, thumbnailUrl: "https://media.example/thumb.png" },
        { ...result, imageUrl: "http://plain.example/a.png" },
      ],
      partial: false,
    });
    const pictures = (choice: string) =>
      searchPreferences.mockResolvedValue({
        ok: true,
        preferences: {
          searchCategory: "web",
          searchLanguage: "default",
          searchFreshness: "anytime",
          searchSafeSearch: 1,
          searchEnabledEngines: [],
          searchDisabledEngines: [],
          externalContent: choice,
        },
      });
    const query = "q=garden&category=images&page=2&language=default&freshness=anytime&safeSearch=1";
    const cases = [
      ["never", query + "&pictures=show", false],
      ["click", query, false],
      ["click", query + "&pictures=show", true],
      ["always", query, true],
    ] as const;
    for (const [choice, address, shown] of cases) {
      pictures(choice);
      const page = event(address);
      const found = await load(page);
      expect(found).toMatchObject({ pictures: { choice, shown } });
      expect(page.locals.remotePictures).toBe(choice !== "never");
      const [first, plain] = found?.results ?? [];
      if (shown) {
        expect(first).toMatchObject({
          thumbnailRemote: "https://media.example/thumb.png",
          previewRemote: "https://media.example/photo.png",
        });
        expect(plain).not.toHaveProperty("previewRemote");
      } else {
        expect(first).not.toHaveProperty("thumbnailRemote");
        expect(first).not.toHaveProperty("previewRemote");
      }
    }
    searchCapabilities.mockResolvedValue({ ok: true, ...filterCaps, categories: ["images"], media: true });
    pictures("always");
    const proxied = (await load(event()))?.results?.[0];
    expect(proxied).toHaveProperty("thumbnailPath");
    expect(proxied).not.toHaveProperty("previewRemote");
  });
});
