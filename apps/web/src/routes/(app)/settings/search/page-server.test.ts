import { beforeEach, describe, expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";
const { preferences, capabilities, setPreferences } = vi.hoisted(() => ({
  preferences: vi.fn(),
  capabilities: vi.fn(),
  setPreferences: vi.fn(),
}));
vi.mock("#lib/server/search.ts", async (original) => ({
  ...(await original<typeof import("#lib/server/search.ts")>()),
  searchPreferences: preferences,
  searchCapabilities: capabilities,
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { setPreferences } }) }));
const values = {
  category: "news",
  language: "fr",
  freshness: "month",
  safeSearch: "0",
  enabledSources: ["brave"],
  removeUnavailable: [] as string[],
};
const body = (data: typeof values) => {
  const params = new URLSearchParams({
    category: data.category,
    language: data.language,
    freshness: data.freshness,
    safeSearch: data.safeSearch,
    sourcesPresent: "1",
  });
  for (const name of data.enabledSources) params.append("enabledSources", name);
  for (const name of data.removeUnavailable) params.append("removeUnavailable", name);
  return params;
};
const event = (data = values) =>
  ({
    locals: { member: { token: "synthetic-session" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.example/settings/search", { method: "POST", body: body(data) }),
  }) as Parameters<NonNullable<typeof actions.save>>[0];
describe("saved search settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    preferences.mockResolvedValue({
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
    capabilities.mockResolvedValue({
      ok: true,
      categories: ["web", "news"],
      media: false,
      languages: ["fr"],
      freshness: ["anytime", "month"],
      safeSearch: [0, 1, 2],
      defaultSafeSearch: 1,
      engines: [
        {
          name: "brave",
          categories: ["web", "news"],
          languages: ["fr"],
          language: true,
          safeSearch: true,
          freshness: true,
          defaultEnabled: true,
          available: true,
          paging: true,
        },
      ],
    });
    setPreferences.mockResolvedValue({ ok: true });
  });
  test("save patches only search defaults and source overrides with numeric zero", async () => {
    expect(await actions.save?.(event())).toEqual({ saved: true });
    expect(setPreferences).toHaveBeenCalledWith(
      "synthetic-session",
      {
        searchCategory: "news",
        searchLanguage: "fr",
        searchFreshness: "month",
        searchSafeSearch: 0,
        searchEnabledEngines: [],
        searchDisabledEngines: [],
      },
      expect.any(AbortSignal),
    );
  });
  test("save and restore failures preserve submitted edits and refusal status", async () => {
    setPreferences.mockResolvedValue({ ok: false, code: "privacy.unavailable" });
    for (const action of [actions.save, actions.restore]) {
      expect(await action?.(event())).toMatchObject({ status: 503, data: { values, error: expect.any(String) } });
    }
  });
  test("restore writes explicit neutral defaults without unrelated fields", async () => {
    expect(await actions.restore?.(event())).toEqual({ restored: true });
    expect(setPreferences).toHaveBeenCalledWith(
      "synthetic-session",
      {
        searchCategory: "web",
        searchLanguage: "default",
        searchFreshness: "anytime",
        searchSafeSearch: 1,
        searchEnabledEngines: [],
        searchDisabledEngines: [],
      },
      expect.any(AbortSignal),
    );
  });
  test("invalid settings never write and preference load failure remains recoverable", async () => {
    expect(await actions.save?.(event({ ...values, safeSearch: "3" }))).toMatchObject({
      status: 400,
      data: { values: { ...values, safeSearch: "3" } },
    });
    expect(setPreferences).not.toHaveBeenCalled();
    preferences.mockResolvedValue({ ok: false, code: "privacy.unavailable" });
    expect(await load(event() as Parameters<typeof load>[0])).toMatchObject({
      preferences: null,
      error: expect.any(String),
    });
  });
  test("preserves unavailable saved overrides and removes them only when explicitly checked", async () => {
    preferences.mockResolvedValue({
      ok: true,
      preferences: {
        searchCategory: "web",
        searchLanguage: "default",
        searchFreshness: "anytime",
        searchSafeSearch: 1,
        searchEnabledEngines: ["gone"],
        searchDisabledEngines: ["old"],
      },
    });
    expect(await actions.save?.(event())).toEqual({ saved: true });
    expect(setPreferences.mock.calls[0]?.[1]).toMatchObject({
      searchEnabledEngines: ["gone"],
      searchDisabledEngines: ["old"],
    });
    expect(await actions.save?.(event({ ...values, removeUnavailable: ["gone"] }))).toEqual({ saved: true });
    expect(setPreferences.mock.calls[1]?.[1]).toMatchObject({
      searchEnabledEngines: [],
      searchDisabledEngines: ["old"],
    });
  });
  test("allows an intentional all-off choice and refuses forged catalog names", async () => {
    expect(await actions.save?.(event({ ...values, enabledSources: [] }))).toEqual({ saved: true });
    expect(setPreferences.mock.calls[0]?.[1]).toMatchObject({
      searchEnabledEngines: [],
      searchDisabledEngines: ["brave"],
    });
    expect(await actions.save?.(event({ ...values, enabledSources: ["not-loaded"] }))).toMatchObject({ status: 400 });
    expect(setPreferences).toHaveBeenCalledTimes(1);
  });
  test("date defaults are checked against selected sources, including default-off opt-ins", async () => {
    const current = await capabilities();
    capabilities.mockResolvedValue({
      ...current,
      engines: [
        { ...current.engines[0], name: "brave", defaultEnabled: true, freshness: false },
        { ...current.engines[0], name: "optional", defaultEnabled: false, freshness: true },
      ],
    });
    expect(await actions.save?.(event({ ...values, enabledSources: ["optional"] }))).toEqual({ saved: true });
    expect(setPreferences.mock.calls[0]?.[1]).toMatchObject({
      searchEnabledEngines: ["optional"],
      searchDisabledEngines: ["brave"],
    });
    expect(await actions.save?.(event({ ...values, enabledSources: ["brave"] }))).toMatchObject({
      status: 400,
      data: { error: expect.stringContaining("Date filters") },
    });
    expect(await actions.save?.(event({ ...values, enabledSources: [] }))).toEqual({ saved: true });
  });
});

describe("pictures in results", () => {
  const picturesEvent = (fields: Record<string, string>) =>
    ({
      locals: { member: { token: "synthetic-session" }, deadline: AbortSignal.timeout(5000) },
      cookies: {},
      request: new Request("https://unset.example/settings/search", {
        method: "POST",
        body: new URLSearchParams(fields),
      }),
    }) as Parameters<NonNullable<typeof actions.pictures>>[0];
  beforeEach(() => {
    vi.clearAllMocks();
    setPreferences.mockResolvedValue({ ok: true });
  });

  test("sends only a changed choice, and never an unknown one", async () => {
    expect(await actions.pictures?.(picturesEvent({ searchPictures: "click", searchPicturesWas: "never" }))).toEqual({
      picturesSaved: true,
    });
    expect(await actions.pictures?.(picturesEvent({ searchPictures: "always", searchPicturesWas: "always" }))).toEqual({
      picturesSaved: true,
    });
    expect(await actions.pictures?.(picturesEvent({ searchPictures: "sometimes" }))).toMatchObject({ status: 400 });
    expect(setPreferences.mock.calls.map((call) => call[1])).toEqual([{ searchPictures: "click" }]);
  });

  test("a refused save keeps the page and says so", async () => {
    setPreferences.mockResolvedValue({ ok: false, code: "service.unavailable" });
    expect(await actions.pictures?.(picturesEvent({ searchPictures: "always" }))).toMatchObject({
      status: 503,
      data: { picturesError: expect.any(String) },
    });
  });
});
