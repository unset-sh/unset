import { describe, expect, test } from "bun:test";
import { NO_SEARCH_CAPABILITIES } from "../../modules/search/contracts.ts";
import { cacheCapabilities, createWebSearch, createSearchCapabilities, createSearchMedia, resultsOf } from "./index.ts";

const answer =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("SearXNG web search", () => {
  test("a title that never ends its markup is read as fast as any other of its length", () => {
    const began = performance.now();
    const results = resultsOf({ results: [{ title: `Bun ${"<".repeat(80_000)}`, url: "https://bun.sh/" }] });
    expect(performance.now() - began).toBeLessThan(500);
    expect(results?.[0]?.title).toStartWith("Bun <");
  });

  test("keeps http(s) results only, cut to the schema's lengths, at most 10", () => {
    const results = resultsOf({
      results: [
        { title: "Bun", url: "https://bun.sh/", content: "A runtime" },
        { title: "Script", url: "javascript:alert(1)", content: "x" },
        { title: "Data", url: "data:text/html,hi" },
        { title: "Relative", url: "/path" },
        { title: "", url: "https://untitled.example/" },
        { title: "T".repeat(300), url: "http://long.example/", content: "C".repeat(900) },
        ...Array.from({ length: 20 }, (_, i) => ({ title: `R${i}`, url: `https://r${i}.example/` })),
      ],
    });
    expect(results?.length).toBe(10);
    expect(results?.[0]).toEqual({ title: "Bun", url: "https://bun.sh/", snippet: "A runtime", engines: [] });
    expect(results?.[1]).toEqual({
      title: "T".repeat(200),
      url: "http://long.example/",
      snippet: "C".repeat(500),
      engines: [],
    });
    expect(results?.[2]).toEqual({ title: "R0", url: "https://r0.example/", snippet: "", engines: [] });
  });

  test("drops unwrapped engine redirects and repeats of a page, and shows markup as plain text", () => {
    const results = resultsOf({
      results: [
        { title: "A - Wikipedia", url: "http://go/v1/Ac456q87GCElaxERGAHK", content: "short" },
        { title: "A - Wikipedia", url: "https://en.wikipedia.org/wiki/A", content: "The letter" },
        { title: "A again", url: "https://www.en.wikipedia.org/wiki/A/#history" },
        { title: "Local", url: "http://localhost:3000/" },
        {
          title: "A &amp; B",
          url: "https://www.merriam-webster.com/dictionary/a",
          content: "Starting With <span class='mwtparahw'>a</span>\n &lt;b&gt;",
        },
      ],
    });
    expect(results).toEqual([
      { title: "A - Wikipedia", url: "https://en.wikipedia.org/wiki/A", snippet: "The letter", engines: [] },
      {
        title: "A & B",
        url: "https://www.merriam-webster.com/dictionary/a",
        snippet: "Starting With a <b>",
        engines: [],
      },
    ]);
  });

  test("an answer with no results list is out of contract", () => {
    expect(resultsOf({})).toBeNull();
    expect(resultsOf(null)).toBeNull();
  });

  test("asks SearXNG's JSON API with the query encoded", async () => {
    const asked: string[] = [];
    const search = createWebSearch({
      origin: "http://searxng:8080",
      fetch: async (input) => {
        asked.push(input instanceof Request ? input.url : input.toString());
        return answer({ results: [] })();
      },
    });
    expect(await search("a&b c")).toEqual({ ok: true, results: [], partial: false });
    expect(asked).toEqual(["http://searxng:8080/search?q=a%26b+c&format=json&categories=general"]);
  });

  test("a failure, a refusal or a bad body is unavailable", async () => {
    const origin = "http://searxng:8080";
    const unavailable = { ok: false, reason: "unavailable" } as const;
    expect(await createWebSearch({ origin, fetch: answer({ results: [] }, 502) })("x")).toEqual(unavailable);
    expect(await createWebSearch({ origin, fetch: answer({ nope: 1 }) })("x")).toEqual(unavailable);
    const throws = async (): Promise<Response> => {
      throw new Error("egress.timeout");
    };
    expect(await createWebSearch({ origin, fetch: throws })("x")).toEqual(unavailable);
    const notJson = async () => new Response("<html>", { status: 200 });
    expect(await createWebSearch({ origin, fetch: notJson })("x")).toEqual(unavailable);
  });
  test("normalizes provenance without collapsing distinct engine identifiers", () => {
    const results = resultsOf({
      results: [
        {
          title: "Garden",
          url: "https://garden.example/",
          engines: [" Brave ", "brave", "", null, "brave.images", "Unknown Engine"],
          engine: "fallback",
        },
        { title: "Fallback", url: "https://fallback.example/", engines: ["", 3], engine: " mojeek " },
      ],
    });
    expect(results?.map((result) => result.engines)).toEqual([["Brave", "brave.images", "Unknown Engine"], ["mojeek"]]);
  });

  test("invalid optional fields leave a usable result and safe metadata survives", () => {
    const results = resultsOf({
      results: [
        {
          title: "Bad optional",
          url: "https://valid.example/",
          author: {},
          publishedDate: "not a date",
          img_src: "javascript:alert(1)",
          thumbnail: "data:image/png,abc",
          engines: {},
        },
        {
          title: "Good optional",
          url: "https://metadata.example/",
          author: "Ada",
          publishedDate: "2026-12-02T12:00:00Z",
          img_src: "https://media.example/full.jpg",
          thumbnail: "https://media.example/thumb.jpg",
        },
      ],
    });
    expect(results?.[0]).toEqual({ title: "Bad optional", url: "https://valid.example/", snippet: "", engines: [] });
    expect(results?.[1]).toMatchObject({
      author: "Ada",
      publishedAt: "2026-12-02T12:00:00.000Z",
      imageUrl: "https://media.example/full.jpg",
      thumbnailUrl: "https://media.example/thumb.jpg",
    });
  });

  test("malformed and wholly unusable records are failure, while an actual empty list is valid", () => {
    expect(resultsOf({ results: [null, 5, { title: "Unsafe", url: "javascript:alert(1)" }] })).toBeNull();
    expect(resultsOf({ results: [] })).toEqual([]);
    expect(resultsOf({ results: [null, { title: "Safe", url: "https://safe.example/" }] })).toHaveLength(1);
  });

  test("paging encodes Unicode and reserved characters without changing the query", async () => {
    let asked = "";
    const search = createWebSearch({
      origin: "http://searxng:8080",
      fetch: async (input) => {
        asked = input instanceof Request ? input.url : input.toString();
        return answer({ results: [] })();
      },
    });
    await search('日本 + "a&b"', 3);
    const url = new URL(asked);
    expect(url.searchParams.get("q")).toBe('日本 + "a&b"');
    expect(url.searchParams.get("pageno")).toBe("3");
    expect(url.searchParams.get("format")).toBe("json");
  });

  test("invalid query or page never asks the provider", async () => {
    let calls = 0;
    const search = createWebSearch({
      origin: "http://searxng:8080",
      fetch: async () => {
        calls++;
        return answer({ results: [] })();
      },
    });
    for (const page of [0, -1, 1.5, 101, Number.NaN])
      expect(await search("x", page)).toEqual({ ok: false, reason: "unavailable" });
    expect(await search("")).toEqual({ ok: false, reason: "unavailable" });
    expect(await search("x".repeat(257))).toEqual({ ok: false, reason: "unavailable" });
    expect(calls).toBe(0);
  });

  test("partial sources retain results; total and malformed failures are not no matches", async () => {
    const origin = "http://searxng:8080";
    const result = { title: "Garden", url: "https://garden.example/" };
    expect(
      await createWebSearch({
        origin,
        fetch: answer({ results: [result], unresponsive_engines: [["brave", "timeout"]] }),
      })("x"),
    ).toMatchObject({ ok: true, partial: true });
    expect(
      await createWebSearch({ origin, fetch: answer({ results: [], unresponsive_engines: [["brave", "timeout"]] }) })(
        "x",
      ),
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(
      await createWebSearch({ origin, fetch: answer({ results: [], unresponsive_engines: "broken" }) })("x"),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
  test("duplicate pages merge provenance without losing first result content", () => {
    const results = resultsOf({
      results: [
        { title: "First", url: "https://garden.example/path/", engines: ["brave"] },
        { title: "Duplicate", url: "https://www.garden.example/path#section", engines: ["BRAVE", "mojeek"] },
      ],
    });
    expect(results).toEqual([
      { title: "First", url: "https://garden.example/path/", snippet: "", engines: ["brave", "mojeek"] },
    ]);
  });
  test("credential-bearing links are rejected and invalid calendar dates are omitted", () => {
    expect(resultsOf({ results: [{ title: "Credential", url: "https://user:password@garden.example/" }] })).toBeNull();
    const results = resultsOf({
      results: [{ title: "Garden", url: "https://garden.example/", publishedDate: "2026-02-31T12:00:00Z" }],
    });
    expect(results?.[0]).not.toHaveProperty("publishedAt");
  });
});

const nativePath = (url = "https://images.example/photo.png") =>
  `/image?${new URLSearchParams({ url, h: "a".repeat(64) }).toString()}`;
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

describe("SearXNG native categories and media", () => {
  test("uses native category selection and valid catalog entries for capabilities", async () => {
    let asked = "";
    await createWebSearch({
      origin: "http://searxng:8080",
      fetch: async (input) => {
        asked = input instanceof Request ? input.url : input.toString();
        return answer({ results: [] })();
      },
    })("garden", 2, "images");
    expect(new URL(asked).searchParams.get("categories")).toBe("images");
    const body = {
      categories: ["music"],
      safe_search: 1,
      search_languages: ["en", "fr"],
      engines: [
        { name: "fixture", enabled: true, categories: ["general", "images", "images", "unknown"] },
        { enabled: false, categories: ["videos"] },
        { name: "fixture news", enabled: true, categories: ["news"] },
        { enabled: "true", categories: ["videos"] },
        null,
      ],
    };
    for (const header of [undefined, "false", "true"]) {
      const found = await createSearchCapabilities({
        origin: "http://searxng:8080",
        fetch: async () =>
          new Response(JSON.stringify(body), { headers: header ? { "x-unset-image-proxy": header } : {} }),
      })();
      expect(found).toMatchObject({
        categories: ["web", "images", "news"],
        media: header === "true",
        defaultSafeSearch: 1,
      });
    }
    for (const body of [{}, { engines: null }])
      expect(await createSearchCapabilities({ origin: "http://searxng:8080", fetch: answer(body) })()).toEqual(
        NO_SEARCH_CAPABILITIES,
      );
  });

  test("retains distinct images on one page and native thumbnail_src metadata", () => {
    const results = resultsOf(
      {
        results: [1, 2].map((n) => ({
          title: `Photo ${n}`,
          url: "https://garden.example/gallery",
          engines: ["duckduckgo images"],
          img_src: nativePath(`https://images.example/${n}.png`),
          thumbnail: "",
          thumbnail_src: nativePath(`https://images.example/thumb${n}.png`),
          resolution: "640 x 480",
        })),
      },
      "images",
    );
    expect(results).toHaveLength(2);
    expect(results?.[0]).toMatchObject({
      imageUrl: "https://images.example/1.png",
      thumbnailUrl: "https://images.example/thumb1.png",
      previewProxy: nativePath("https://images.example/1.png"),
      thumbnailProxy: nativePath("https://images.example/thumb1.png"),
      width: 640,
      height: 480,
    });
  });

  test("rejects malformed signed paths before any provider call", async () => {
    let calls = 0;
    const media = createSearchMedia({
      origin: "http://searxng:8080",
      fetch: async () => {
        calls++;
        return new Response(png);
      },
    });
    const bad = [
      "https://evil.example/image",
      "//evil.example/image",
      "/search?q=x",
      nativePath() + "&extra=1",
      nativePath() + "&h=" + "a".repeat(64),
      nativePath("http://127.0.0.1/x"),
      nativePath("http://localhost/x"),
      nativePath("https://user:pass@example.com/x"),
      nativePath().replace("h=", "h=Z"),
    ];
    for (const path of bad) expect(await media(path)).toEqual({ ok: false, reason: "unavailable" });
    expect(calls).toBe(0);
  });

  test("relays bounded raster bytes and rejects native signature refusals, wrong types and oversize bodies", async () => {
    const cases = [
      { bytes: png, type: "image/png", status: 200, ok: true },
      { bytes: png, type: "image/png", status: 400, ok: false },
      { bytes: png, type: "image/svg+xml", status: 200, ok: false },
      { bytes: new TextEncoder().encode("<html>"), type: "image/png", status: 200, ok: false },
      { bytes: new Uint8Array(5 * 1024 * 1024 + 1), type: "image/png", status: 200, ok: false },
    ];
    for (const item of cases) {
      const bytes = item.bytes.slice();
      if (bytes.length > 8) bytes.set(png);
      const media = createSearchMedia({
        origin: "http://searxng:8080",
        fetch: async (input) => {
          expect(new URL(input instanceof Request ? input.url : input).origin).toBe("http://searxng:8080");
          return new Response(bytes, { status: item.status, headers: { "content-type": item.type } });
        },
      });
      expect((await media(nativePath())).ok).toBe(item.ok);
    }
  });
});

describe("SearXNG search filters", () => {
  test("forwards explicit SafeSearch zero, language and freshness with category and page", async () => {
    let asked = "";
    const search = createWebSearch({
      origin: "http://searxng:8080",
      fetch: async (input) => {
        asked = input instanceof Request ? input.url : input.toString();
        return answer({ results: [], unresponsive_engines: [] })();
      },
    });
    expect(await search("日本 + garden", 3, "news", { language: "en", freshness: "month", safeSearch: 0 })).toEqual({
      ok: true,
      results: [],
      partial: false,
    });
    const params = new URL(asked).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      q: "日本 + garden",
      format: "json",
      categories: "news",
      pageno: "3",
      language: "en",
      time_range: "month",
      safesearch: "0",
    });
  });
  test("selected engines are exact native sources without category union or query rewriting", async () => {
    let asked = "";
    const search = createWebSearch({
      origin: "http://searxng:8080",
      fetch: async (input) => {
        asked = input instanceof Request ? input.url : input.toString();
        return answer({ results: [] })();
      },
    });
    expect((await search("!wp :fr garden", 2, "web", { engines: ["duckduckgo", "brave"], freshness: "week" })).ok).toBe(
      true,
    );
    expect(Object.fromEntries(new URL(asked).searchParams)).toEqual({
      q: "!wp :fr garden",
      format: "json",
      engines: "duckduckgo,brave",
      pageno: "2",
      time_range: "week",
    });
    expect((await search("garden", 1, "images", { engines: ["duckduckgo images"] })).ok).toBe(true);
    expect(new URL(asked).searchParams.get("engines")).toBe("duckduckgo images");
    expect(new URL(asked).searchParams.has("categories")).toBe(false);
  });
  test("forwards Past week as the native week time range", async () => {
    let asked = "";
    const search = createWebSearch({
      origin: "http://searxng:8080",
      fetch: async (input) => {
        asked = input instanceof Request ? input.url : input.toString();
        return answer({ results: [] })();
      },
    });
    expect((await search("garden", 1, "web", { freshness: "week" })).ok).toBe(true);
    expect(new URL(asked).searchParams.get("time_range")).toBe("week");
  });
  test("omitted and neutral filters leave native defaults untouched", async () => {
    const asked: URL[] = [];
    const search = createWebSearch({
      origin: "http://searxng:8080",
      fetch: async (input) => {
        asked.push(new URL(input instanceof Request ? input.url : input));
        return answer({ results: [] })();
      },
    });
    await search("garden");
    await search("garden", 1, "web", { language: "default", freshness: "anytime" });
    for (const url of asked)
      for (const key of ["language", "time_range", "safesearch", "pageno"])
        expect(url.searchParams.has(key)).toBe(false);
  });
  test("invalid filter values never call the provider", async () => {
    let calls = 0;
    const search = createWebSearch({
      origin: "http://searxng:8080",
      fetch: async () => {
        calls++;
        return answer({ results: [] })();
      },
    });
    for (const filters of [
      { safeSearch: -1 },
      { safeSearch: 3 },
      { safeSearch: 0.5 },
      { freshness: "fortnight" },
      { engines: [] },
      { engines: "brave" },
      { engines: ["brave", "brave"] },
      { engines: ["brave,duckduckgo"] },
      { engines: [" brave"] },
      { engines: ["brave\n"] },
      { engines: ["b".repeat(101)] },
      { engines: Array.from({ length: 501 }, (_, index) => `engine${index}`) },
      { language: "en&engines=evil" },
    ]) {
      expect(await search("garden", 1, "web", filters as never)).toEqual({ ok: false, reason: "unavailable" });
    }
    expect(calls).toBe(0);
  });
});

test("capabilities intersect actual instance languages with enabled engine traits and retain partial support", async () => {
  const config = {
    safe_search: 0,
    search_languages: ["en", "fr", "de"],
    engines: [
      {
        name: "Web",
        enabled: true,
        categories: ["general"],
        languages: ["en", "es"],
        regions: ["fr"],
        language_support: true,
        time_range_support: true,
        safesearch: true,
      },
      {
        name: "Images",
        enabled: true,
        categories: ["images", "web"],
        languages: ["de"],
        language_support: true,
        time_range_support: false,
        safesearch: false,
      },
      { name: "Disabled", enabled: false, categories: ["news"], languages: ["fr"], language_support: true },
    ],
  };
  const caps = await createSearchCapabilities({ origin: "http://searxng:8080", fetch: answer(config) })();
  expect(caps.languages).toEqual(["de", "en", "fr"]);
  expect(caps.defaultSafeSearch).toBe(0);
  expect(caps.engines[1]).toMatchObject({ categories: ["images"], freshness: false, safeSearch: false });
  expect(caps.categories).toEqual(["web", "images", "news"]);
  expect(caps.freshness).toEqual(["anytime", "day", "week", "month", "year"]);
  expect(
    await createSearchCapabilities({ origin: "http://searxng:8080", fetch: answer({ ...config, safe_search: 3 }) })(),
  ).toEqual(NO_SEARCH_CAPABILITIES);
});

test("catalog retains default-disabled and unsupported sources with native metadata", async () => {
  const config = {
    safe_search: 1,
    search_languages: ["en", "fr"],
    engines: [
      {
        name: "maps source",
        enabled: false,
        engine_type: "online",
        categories: ["map"],
        shortcut: "maps",
        paging: true,
      },
      {
        name: "answer source",
        enabled: true,
        engine_type: "offline",
        categories: ["other"],
        languages: ["fr"],
        language_support: true,
        time_range_support: true,
      },
      { name: "maps source", enabled: true, categories: ["map"] },
    ],
  };
  const caps = await createSearchCapabilities({ origin: "http://searxng:8080", fetch: answer(config) })();
  expect(caps.engines).toHaveLength(2);
  expect(caps.engines[0]).toMatchObject({
    name: "maps source",
    defaultEnabled: false,
    available: true,
    shortcut: "maps",
    paging: true,
  });
  expect(caps.engines[1]).toMatchObject({
    name: "answer source",
    defaultEnabled: true,
    available: false,
    paging: false,
  });
  expect(caps.categories).toEqual(["map"]);
  expect(caps.languages).toEqual([]);
  expect(caps.freshness).toEqual(["anytime"]);
});

test("capabilities are shared for a minute, but an unavailable answer is asked again", async () => {
  const answers = [NO_SEARCH_CAPABILITIES, { ...NO_SEARCH_CAPABILITIES, categories: ["web" as const] }];
  let asked = 0;
  let clock = 0;
  const caps = cacheCapabilities(
    async () => answers[Math.min(asked++, 1)] ?? NO_SEARCH_CAPABILITIES,
    60_000,
    () => clock,
  );
  expect(await caps()).toBe(NO_SEARCH_CAPABILITIES);
  await caps();
  await caps();
  expect(asked).toBe(2);
  clock = 59_999;
  await caps();
  expect(asked).toBe(2);
  clock = 60_000;
  await caps();
  expect(asked).toBe(3);
});
