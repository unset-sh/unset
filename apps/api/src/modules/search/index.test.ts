import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import { problemOf } from "../../app-tests/test-deps/requests.ts";

const SEARCH_CAPS = {
  categories: ["web", "images", "videos", "news"] as const,
  media: false,
  languages: ["en", "fr"],
  freshness: ["anytime", "day", "week", "month", "year"] as const,
  safeSearch: [0, 1, 2] as const,
  defaultSafeSearch: 1 as const,
  engines: [
    {
      name: "image default",
      defaultEnabled: true,
      available: true,
      paging: true,
      categories: ["images"] as const,
      languages: [],
      language: false,
      freshness: false,
      safeSearch: true,
    },
    {
      name: "brave",
      defaultEnabled: true,
      available: true,
      paging: true,
      categories: ["web", "news"] as const,
      languages: ["en", "fr"],
      language: true,
      freshness: true,
      safeSearch: true,
    },
  ],
};

describe("people search", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  /** The caller is an active member. */
  const active = { may: async () => "allow" as const };
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const visitor = { current: async () => null };
  const find = (app: ReturnType<typeof internalApi>, query = "") =>
    app.handle(new Request(`http://backend/search/people${query}`));
  const ADA = {
    did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
    handle: "ada.test",
    displayName: "Ada",
  };
  const BEA = {
    did: "did:plc:cccccccccccccccccccccccc",
    handle: "bea.test",
    displayName: "Bea",
  };
  const hiding = (blocked: string[] = [], muted: string[] = [], blockedMe: string[] = [], unreadable: string[] = []) =>
    ({
      hidden: async () => ({
        ok: true,
        value: { blocked: new Set(blocked), muted: new Set(muted) },
      }),
      safety: async (owner: string, viewer: string) => {
        expect(viewer).toBe(ME);
        if (unreadable.includes(owner)) return { ok: false, failure: "pds_unreachable" };
        return { ok: true, value: { blocked: blockedMe.includes(owner), muted: false } };
      },
    }) as never;

  test("a member gets the people the query finds, and the latest edits without one", async () => {
    const asked: (string | null)[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        graph: hiding(),
        searchPeople: async (words) => {
          asked.push(words);
          return { people: [ADA], more: false };
        },
      }),
    );
    const response = await find(app, "?q=ada");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [ADA] });
    expect((await find(app)).status).toBe(200);
    expect(asked).toEqual(["ada", null]);
  });

  test("the order is the latest edits unless joined is asked for, and nothing else is taken", async () => {
    const orders: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: visitor,
        searchPeople: async (_, __, ___, order) => {
          orders.push(order);
          return { people: [ADA], more: false };
        },
      }),
    );
    expect((await find(app)).status).toBe(200);
    expect((await find(app, "?order=joined")).status).toBe(200);
    expect((await find(app, "?order=updated&q=ada")).status).toBe(200);
    expect((await find(app, "?order=popular")).status).toBe(422);
    expect(orders).toEqual(["updated", "joined", "updated"]);
  });

  test("a visitor without a session browses everyone, and no blocks are read", async () => {
    let read = 0;
    const app = internalApi(
      testDeps({
        sessions: visitor,
        graph: {
          hidden: async () => {
            read += 1;
            return { ok: false, failure: "pds_unreachable" };
          },
        } as never,
        searchPeople: async (_, excluded) => ({
          people: excluded.length === 0 ? [ADA, BEA] : [],
          more: false,
        }),
      }),
    );
    const response = await find(app, "?q=a");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [ADA, BEA] });
    expect(read).toBe(0);
  });

  test("pages follow the cursor, which names the next page only while there is one", async () => {
    const pages: number[] = [];
    const app = internalApi(
      testDeps({
        sessions: visitor,
        searchPeople: async (_, __, page) => {
          pages.push(page);
          return { people: [page === 1 ? ADA : BEA], more: page === 1 };
        },
      }),
    );
    expect(await (await find(app)).json()).toEqual({
      data: [ADA],
      cursor: "2",
    });
    expect(await (await find(app, "?cursor=2")).json()).toEqual({
      data: [BEA],
    });
    expect(pages).toEqual([1, 2]);
    for (const cursor of ["0", "x", "100", "-1"]) expect((await find(app, `?cursor=${cursor}`)).status).toBe(422);
    expect(await (await find(app, "?cursor=51")).json()).toEqual({ data: [] });
    expect(pages).toEqual([1, 2]);
  });

  test("an index that cannot answer is 503 search_unavailable", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        graph: hiding(),
        searchPeople: async () => {
          throw new Error("down");
        },
      }),
    );
    const response = await find(app, "?q=ada");
    expect(response.status).toBe(503);
    expect(((await problemOf(response)) as { code: string }).code).toBe("search_unavailable");
  });

  test("people the member blocked or muted are left out, and unreadable blocks show no one", async () => {
    const found = (graph: never) =>
      find(
        internalApi(
          testDeps({
            sessions: signedIn,
            authorizer: active,
            graph,
            searchPeople: async (_, excluded) => ({
              people: [ADA, BEA].filter((person) => !excluded.includes(person.did)),
              more: false,
            }),
          }),
        ),
        "?q=a",
      );
    expect(await (await found(hiding([ADA.did]))).json()).toEqual({
      data: [BEA],
    });
    expect(await (await found(hiding([], [BEA.did]))).json()).toEqual({
      data: [ADA],
    });
    const down = await found({
      hidden: async () => ({ ok: false, failure: "pds_unreachable" }),
    } as never);
    expect(down.status).toBe(503);
  });

  test("people who blocked the member, or whose blocks cannot be read, are left out of the page", async () => {
    const found = (graph: never) =>
      find(
        internalApi(
          testDeps({
            sessions: signedIn,
            authorizer: active,
            graph,
            searchPeople: async () => ({ people: [ADA, BEA], more: true }),
          }),
        ),
        "?q=a",
      );
    expect(await (await found(hiding([], [], [ADA.did]))).json()).toEqual({ data: [BEA], cursor: "2" });
    expect(await (await found(hiding([], [], [], [BEA.did]))).json()).toEqual({ data: [ADA], cursor: "2" });
    expect(await (await found(hiding())).json()).toEqual({ data: [ADA, BEA], cursor: "2" });
  });
});

describe("web search", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  /** The caller is an active member. */
  const active = { may: async () => "allow" as const };
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const search = (app: ReturnType<typeof internalApi>, q: string) =>
    app.handle(new Request(`http://backend/search/web?${new URLSearchParams({ q }).toString()}`));
  const RESULT = {
    title: "Bun",
    url: "https://bun.sh/",
    snippet: "A runtime",
    engines: ["brave"],
  };

  test("a member gets the provider's results for the query", async () => {
    const asked: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async (query) => {
          asked.push(query);
          return { ok: true, results: [RESULT], partial: false };
        },
      }),
    );
    const response = await search(app, "bun runtime");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [RESULT], partial: false });
    expect(asked).toEqual(["bun runtime"]);
  });

  test("pictures keep only SearXNG's signed paths, and the originals stay destinations", async () => {
    const pictured = {
      ...RESULT,
      thumbnailUrl: "https://i.example/t.jpg",
      imageUrl: "https://i.example/i.jpg",
      thumbnailProxy: "/image?url=https%3A%2F%2Fi.example%2Ft.jpg&h=abc",
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async () => ({ ok: true, results: [pictured, RESULT], partial: false }),
      }),
    );
    const response = await search(app, "bun");
    expect(await response.json()).toEqual({ data: [pictured, RESULT], partial: false });
  });

  test("an empty or too long query is 422 before the session is read", async () => {
    const app = internalApi(testDeps());
    expect((await search(app, "")).status).toBe(422);
    expect((await search(app, "q".repeat(257))).status).toBe(422);
  });

  test("a provider that cannot answer is 503 search_unavailable", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async () => ({ ok: false, reason: "unavailable" }),
      }),
    );
    const response = await search(app, "x");
    expect(response.status).toBe(503);
    expect(((await problemOf(response)) as { code: string }).code).toBe("search_unavailable");
  });
  test("forwards a validated page and exposes partial success", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async (query, page, category) => {
          asked.push([query, page, category]);
          return { ok: true, results: [RESULT], partial: true };
        },
      }),
    );
    const response = await app.handle(new Request("http://backend/search/web?q=garden&page=3&category=images"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [RESULT], partial: true });
    expect(asked).toEqual([["garden", 3, "images"]]);
    expect((await app.handle(new Request("http://backend/search/web?q=x&category=music"))).status).toBe(422);
    for (const page of ["0", "-1", "1.5", "101", "abc"]) {
      expect((await app.handle(new Request(`http://backend/search/web?q=garden&page=${page}`))).status).toBe(422);
    }
    expect(asked).toHaveLength(1);
  });
});

describe("search capabilities and media", () => {
  /** The caller is an active member. */
  const active = { may: async () => "allow" as const };
  const signedIn = {
    current: async () => ({
      did: parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did,
      expiresAt: new Date(),
    }),
  };
  test("returns enabled categories and explicitly disabled media", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        searchCapabilities: async () => ({
          ...SEARCH_CAPS,
          categories: ["web", "images"],
          media: false,
        }),
      }),
    );
    expect(await (await app.handle(new Request("http://backend/search/capabilities"))).json()).toEqual({
      ...SEARCH_CAPS,
      categories: ["web", "images"],
      media: false,
    });
  });
  test("relays authenticated bytes privately and maps provider refusal", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const path = "/image?url=https://example.com/a&h=" + "a".repeat(64);
    for (const ok of [true, false]) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: active,
          searchCapabilities: async () => SEARCH_CAPS,
          searchMedia: async (asked) => {
            expect(asked).toBe(path);
            return ok ? { ok: true, bytes, contentType: "image/png" } : { ok: false, reason: "unavailable" };
          },
        }),
      );
      const response = await app.handle(
        new Request("http://backend/search/media?" + new URLSearchParams({ path }).toString()),
      );
      expect(response.status).toBe(ok ? 200 : 503);
      if (ok) {
        expect(response.headers.get("x-image-content-type")).toBe("image/png");
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
      }
    }
  });
});

describe("search filter validation", () => {
  /** The caller is an active member. */
  const active = { may: async () => "allow" as const };
  const signedIn = {
    current: async () => ({
      did: parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did,
      expiresAt: new Date(),
    }),
  };
  test("explicit zero and all filters reach provider; unsupported values never do", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async (...args) => {
          asked.push(args);
          return { ok: true, results: [], partial: true };
        },
      }),
    );
    const response = await app.handle(
      new Request("http://backend/search/web?q=garden&category=news&page=3&language=fr&freshness=month&safeSearch=0"),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [], partial: true });
    expect(asked).toEqual([["garden", 3, "news", { language: "fr", freshness: "month", safeSearch: 0 }]]);
    for (const query of [
      "safeSearch=3",
      "safeSearch=-1",
      "safeSearch=0.5",
      "safeSearch=off",
      "freshness=fortnight",
      "language=zz",
      "category=images&freshness=day",
      "category=music",
    ])
      expect((await app.handle(new Request("http://backend/search/web?q=garden&" + query))).status).toBe(422);
    expect(asked).toHaveLength(1);
    expect((await app.handle(new Request("http://backend/search/web?q=garden"))).status).toBe(200);
    expect(asked[1]).toEqual(["garden", 1, "web", {}]);
  });
  test("advertises and accepts the native weekly range", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        searchCapabilities: async () => SEARCH_CAPS,
        searchWeb: async (...args) => {
          asked.push(args);
          return { ok: true, results: [], partial: false };
        },
      }),
    );
    const capabilities = await app.handle(new Request("http://backend/search/capabilities"));
    expect(capabilities.status).toBe(200);
    expect(await capabilities.json()).toMatchObject({
      freshness: ["anytime", "day", "week", "month", "year"],
    });
    const found = await app.handle(new Request("http://backend/search/web?q=garden&freshness=week"));
    expect(found.status).toBe(200);
    expect(asked).toEqual([["garden", 1, "web", { freshness: "week" }]]);
    expect(
      (await app.handle(new Request("http://backend/search/web?q=garden&category=images&freshness=week"))).status,
    ).toBe(422);
    expect(asked).toHaveLength(1);
  });
  test("source selections require advertised category membership and selected date support", async () => {
    const asked: unknown[] = [];
    const capabilities = {
      ...SEARCH_CAPS,
      engines: [
        ...SEARCH_CAPS.engines,
        {
          name: "encyclopedia",
          defaultEnabled: true,
          available: true,
          paging: true,
          categories: ["web"] as const,
          languages: [],
          language: false,
          freshness: false,
          safeSearch: false,
        },
        {
          name: "image source",
          defaultEnabled: true,
          available: true,
          paging: true,
          categories: ["images"] as const,
          languages: [],
          language: false,
          freshness: false,
          safeSearch: false,
        },
      ],
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        searchCapabilities: async () => capabilities,
        searchWeb: async (...args) => {
          asked.push(args);
          return { ok: true, results: [], partial: false };
        },
      }),
    );
    const request = (engines: string, extra = "") =>
      app.handle(new Request(`http://backend/search/web?q=garden&engines=${encodeURIComponent(engines)}${extra}`));
    expect((await request("brave,encyclopedia", "&freshness=week")).status).toBe(200);
    expect(asked).toEqual([["garden", 1, "web", { freshness: "week", engines: ["brave", "encyclopedia"] }]]);
    expect((await request("encyclopedia")).status).toBe(200);
    expect((await request("image source", "&category=images")).status).toBe(200);
    for (const engines of [
      "",
      "unknown",
      "image source",
      "brave,brave",
      "brave,",
      " brave",
      "brave\n",
      "b".repeat(101),
    ])
      expect((await request(engines)).status).toBe(422);
    expect((await request("encyclopedia", "&freshness=week")).status).toBe(422);
    expect(asked).toHaveLength(3);
  });
  test("catalog opt-ins are selectable while non-online sources and empty native defaults are refused", async () => {
    const asked: unknown[] = [];
    const base = {
      languages: [],
      language: false,
      freshness: false,
      safeSearch: false,
      paging: false,
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        searchCapabilities: async () => ({
          ...SEARCH_CAPS,
          categories: ["web", "map"],
          engines: [
            {
              ...base,
              name: "web default",
              categories: ["web"],
              defaultEnabled: true,
              available: true,
            },
            {
              ...base,
              name: "calculator",
              categories: ["web"],
              defaultEnabled: true,
              available: false,
            },
            {
              ...base,
              name: "map opt-in",
              categories: ["map"],
              defaultEnabled: false,
              available: true,
            },
          ],
        }),
        searchWeb: async (...args) => {
          asked.push(args);
          return { ok: true, results: [], partial: false };
        },
      }),
    );
    const request = (params: string) => app.handle(new Request(`http://backend/search/web?q=garden&${params}`));
    expect((await request("category=web")).status).toBe(200);
    expect(asked).toEqual([["garden", 1, "web", { engines: ["web default"] }]]);
    expect((await request("category=web&engines=calculator")).status).toBe(422);
    expect((await request("category=map")).status).toBe(422);
    expect((await request("category=map&engines=map%20opt-in")).status).toBe(200);
    expect(asked[1]).toEqual(["garden", 1, "map", { engines: ["map opt-in"] }]);
  });
  test("one search asks at most twelve sources, chosen or by default", async () => {
    const asked: (readonly string[] | undefined)[] = [];
    const sources = (count: number, defaultEnabled: boolean) =>
      Array.from({ length: count }, (_, i) => ({
        name: `${defaultEnabled ? "default" : "extra"} ${i}`,
        defaultEnabled,
        available: true,
        paging: true,
        categories: ["web"] as const,
        languages: [],
        language: false,
        freshness: false,
        safeSearch: false,
      }));
    const over = (defaults: number) =>
      internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: active,
          searchCapabilities: async () => ({
            ...SEARCH_CAPS,
            engines: [...sources(defaults, true), ...sources(60, false)],
          }),
          searchWeb: async (...args) => {
            asked.push(args[3]?.engines);
            return { ok: true, results: [], partial: false };
          },
        }),
      );
    const extras = (count: number) =>
      new URLSearchParams({ q: "garden", engines: Array.from({ length: count }, (_, i) => `extra ${i}`).join(",") });
    const app = over(3);
    expect((await app.handle(new Request(`http://backend/search/web?${extras(13).toString()}`))).status).toBe(422);
    expect(asked).toEqual([]);
    expect((await app.handle(new Request(`http://backend/search/web?${extras(12).toString()}`))).status).toBe(200);
    expect(asked[0]).toHaveLength(12);
    expect((await over(13).handle(new Request("http://backend/search/web?q=garden"))).status).toBe(200);
    expect(asked[1]).toHaveLength(12);
    expect((await over(12).handle(new Request("http://backend/search/web?q=garden"))).status).toBe(200);
    expect(asked[2]).toBeUndefined();
  });
  test("a default source that is offline takes no place among the twelve, and one to opt in to changes nothing", async () => {
    const asked: (readonly string[] | undefined)[] = [];
    const source = (name: string, defaultEnabled: boolean, available: boolean) => ({
      name,
      defaultEnabled,
      available,
      paging: true,
      categories: ["web"] as const,
      languages: [],
      language: false,
      freshness: false,
      safeSearch: false,
    });
    const online = Array.from({ length: 12 }, (_, i) => source(`default ${i}`, true, true));
    const search = (first: ReturnType<typeof source>) =>
      internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: active,
          searchCapabilities: async () => ({ ...SEARCH_CAPS, engines: [first, ...online] }),
          searchWeb: async (...args) => {
            asked.push(args[3]?.engines);
            return { ok: true, results: [], partial: false };
          },
        }),
      ).handle(new Request("http://backend/search/web?q=garden"));
    expect((await search(source("offline", true, false))).status).toBe(200);
    expect((await search(source("offline extra", false, false))).status).toBe(200);
    expect(asked).toEqual([online.map(({ name }) => name), undefined]);
  });
  test("unavailable capabilities fail recoverably before search", async () => {
    let calls = 0;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: active,
        searchCapabilities: async () => ({ ...SEARCH_CAPS, categories: [] }),
        searchWeb: async () => {
          calls++;
          return { ok: true, results: [], partial: false };
        },
      }),
    );
    expect((await app.handle(new Request("http://backend/search/web?q=garden&safeSearch=2"))).status).toBe(503);
    expect(calls).toBe(0);
  });
});
