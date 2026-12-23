// GET and PATCH /me/preferences: the caller's own, from their private space; a partial edit keeps the rest.
import { describe, expect, test } from "bun:test";
import { internalApi } from "../../app.ts";
import { testDeps, WEB_ORIGIN } from "../../app-tests/test-deps/index.ts";
import type { Did } from "../../shared/identity/index.ts";
import { readPreferences } from "../../shared/records/preferences.ts";
import { createPreferences } from "./preferences.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const WEB = WEB_ORIGIN;

function app(stored: unknown) {
  let record = stored;
  const preferences = createPreferences(
    {
      load: async () => ({ ok: true, value: record, cid: null }),
      saveOver: async (_did, value) => {
        record = value;
        return { ok: true };
      },
    },
    (_did, work) => work(),
    () => "2026-12-02T00:00:00Z",
  );
  const api = internalApi(
    testDeps({
      sessions: { current: async () => ({ did: DID, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" },
      preferences,
    }),
  );
  return { api, stored: () => record };
}

describe("/me/preferences", () => {
  test("a member with no record reads the defaults", async () => {
    const response = await app(null).api.handle(new Request("http://backend/me/preferences"));
    expect(await response.json()).toEqual(readPreferences(null));
  });

  test("a partial edit sets those fields and keeps the others", async () => {
    const { api, stored } = app({
      $type: "sh.unset.preferences",
      appearance: { theme: "light" },
      privacy: { friendRequests: "nobody" },
    });
    const response = await api.handle(
      new Request("http://backend/me/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json", origin: WEB, cookie: "s=1" },
        body: JSON.stringify({ followerCount: "chosen", publicFollows: true }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ followerCount: "chosen", publicFollows: true });
    expect(stored()).toMatchObject({
      appearance: { theme: "light" },
      privacy: { friendRequests: "nobody", followerCount: "chosen" },
    });
  });

  test("the choice for each picture label is saved whole", async () => {
    const { api, stored } = app(null);
    const choices = { nudity: "show", sexual: "blur", porn: "hide", graphicMedia: "hide" };
    const response = await api.handle(
      new Request("http://backend/me/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json", origin: WEB, cookie: "s=1" },
        body: JSON.stringify({ sensitivePictures: choices }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ sensitivePictures: choices });
    expect(stored()).toMatchObject({ content: { sensitivePictures: choices } });
  });

  test("a picture label edit changes only the labels it names", async () => {
    const { api, stored } = app({ content: { sensitivePictures: { nudity: "show", porn: "hide" } } });
    const response = await api.handle(
      new Request("http://backend/me/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json", origin: WEB, cookie: "s=1" },
        body: JSON.stringify({ sensitivePictures: { sexual: "hide" } }),
      }),
    );
    expect(response.status).toBe(200);
    // graphicMedia was never chosen, so it stays absent and follows the default.
    expect(stored()).toHaveProperty("content.sensitivePictures", { nudity: "show", porn: "hide", sexual: "hide" });
  });

  test("a picture label choice outside show, blur and hide is refused", async () => {
    const response = await app(null).api.handle(
      new Request("http://backend/me/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json", origin: WEB, cookie: "s=1" },
        body: JSON.stringify({
          sensitivePictures: { nudity: "peek", sexual: "blur", porn: "blur", graphicMedia: "blur" },
        }),
      }),
    );
    expect(response.status).toBe(422);
  });

  test("a value outside the lexicon is refused as invalid_request", async () => {
    const response = await app(null).api.handle(
      new Request("http://backend/me/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json", origin: WEB, cookie: "s=1" },
        body: JSON.stringify({ followerCount: "everyone" }),
      }),
    );
    expect(response.status).toBe(422);
  });
});

describe("private search defaults", () => {
  const patch = (body: unknown) =>
    new Request("http://backend/me/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: WEB, cookie: "s=1" },
      body: JSON.stringify(body),
    });
  test("roundtrips weekly freshness and explicit Off while preserving unrelated fields across a privacy update", async () => {
    const { api, stored } = app({ appearance: { theme: "dark" }, privacy: { publicFriends: true } });
    expect(
      (
        await api.handle(
          patch({ searchCategory: "news", searchLanguage: "fr", searchFreshness: "week", searchSafeSearch: 0 }),
        )
      ).status,
    ).toBe(200);
    expect((await api.handle(patch({ followerCount: "friends" }))).status).toBe(200);
    expect(await (await api.handle(new Request("http://backend/me/preferences"))).json()).toMatchObject({
      searchCategory: "news",
      searchLanguage: "fr",
      searchFreshness: "week",
      searchSafeSearch: 0,
      publicFriends: true,
      followerCount: "friends",
    });
    expect(stored()).toMatchObject({ appearance: { theme: "dark" } });
  });
  test("saved source overrides roundtrip without provider access and reject overlapping edits", async () => {
    const { api, stored } = app({ appearance: { theme: "dark" } });
    expect(
      (
        await api.handle(
          patch({
            searchEnabledEngines: ["default off source"],
            searchDisabledEngines: ["brave"],
            searchCategory: "science",
          }),
        )
      ).status,
    ).toBe(200);
    const saved = stored();
    expect(await (await api.handle(new Request("http://backend/me/preferences"))).json()).toMatchObject({
      searchEnabledEngines: ["default off source"],
      searchDisabledEngines: ["brave"],
      searchCategory: "science",
    });
    expect((await api.handle(patch({ searchEnabledEngines: ["brave"] }))).status).toBe(422);
    expect(stored()).toEqual(saved);
    expect((await api.handle(patch({ searchEnabledEngines: ["brave"], searchDisabledEngines: [] }))).status).toBe(200);
    for (const names of [
      ["brave", "brave"],
      [""],
      [" brave"],
      ["brave "],
      ["brave,ddg"],
      ["\u0000x"],
      ["x\n"],
      ["x".repeat(101)],
      Array.from({ length: 501 }, (_, n) => `engine${n}`),
    ])
      expect((await api.handle(patch({ searchEnabledEngines: names }))).status).toBe(422);
  });
  test("invalid search settings are refused without replacing stored data", async () => {
    const old = { search: { safeSearch: 2 } };
    const { api, stored } = app(old);
    for (const body of [
      { searchCategory: "maps" },
      { searchLanguage: "en&x=1" },
      { searchFreshness: "fortnight" },
      { searchSafeSearch: 3 },
      { searchSafeSearch: "0" },
      { reset: ["theme"] },
      { searchSafeSearch: 0, reset: ["searchSafeSearch"] },
      { was: { searchSafeSearch: 3 } },
    ])
      expect((await api.handle(patch(body))).status).toBe(422);
    expect(stored()).toEqual(old);
  });
  test("a stale save answers conflict, and a reset goes back to the default", async () => {
    const { api, stored } = app({ search: { safeSearch: 2 } });
    expect((await api.handle(patch({ searchSafeSearch: 0, was: { searchSafeSearch: 1 } }))).status).toBe(409);
    expect(stored()).toEqual({ search: { safeSearch: 2 } });
    const reset = await api.handle(patch({ reset: ["searchSafeSearch"], was: { searchSafeSearch: 2 } }));
    expect(await reset.json()).toMatchObject({ searchSafeSearch: 1 });
    expect(stored()).not.toHaveProperty("search");
  });
  test("anonymous and denied callers never reach private preference operations", async () => {
    let calls = 0;
    const preferences = {
      get: async () => {
        calls++;
        return { ok: true as const, preferences: readPreferences(null) };
      },
      edit: async () => {
        calls++;
        return { ok: true as const, preferences: readPreferences(null) };
      },
    };
    for (const signedIn of [false, true]) {
      const api = internalApi(
        testDeps({
          sessions: { current: async () => (signedIn ? { did: DID, expiresAt: new Date() } : null) },
          authorizer: { may: async () => "deny" },
          preferences,
        }),
      );
      for (const request of [new Request("http://backend/me/preferences"), patch({ searchSafeSearch: 0 })])
        expect((await api.handle(request)).status).toBe(signedIn ? 403 : 401);
    }
    expect(calls).toBe(0);
  });
  test("private store scope and session failures retain their HTTP meaning", async () => {
    for (const [reason, status] of [
      ["scope_missing", 403],
      ["session_ended", 401],
      ["pds_unreachable", 503],
    ] as const) {
      const api = internalApi(
        testDeps({
          sessions: { current: async () => ({ did: DID, expiresAt: new Date() }) },
          authorizer: { may: async () => "allow" },
          preferences: { get: async () => ({ ok: false, reason }), edit: async () => ({ ok: false, reason }) },
        }),
      );
      for (const request of [new Request("http://backend/me/preferences"), patch({ searchSafeSearch: 0 })]) {
        const response = await api.handle(request);
        expect(response.status).toBe(status);
        expect(await response.json()).toMatchObject({ code: reason });
      }
    }
  });
});
