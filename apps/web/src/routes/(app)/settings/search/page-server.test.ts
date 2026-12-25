import { beforeEach, describe, expect, test, vi } from "vitest";
import { MAX_SEARCH_SOURCES } from "#lib/search.ts";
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
/** What the page showed when it was opened. */
const DEFAULTS = { categoryWas: "web", languageWas: "default", freshnessWas: "anytime", safeSearchWas: "1" };
type Shown = Partial<typeof DEFAULTS> & { enabled?: string[]; disabled?: string[] };
const body = (data: typeof values, { enabled = [], disabled = [], ...shown }: Shown) => {
  const params = new URLSearchParams({
    category: data.category,
    language: data.language,
    freshness: data.freshness,
    safeSearch: data.safeSearch,
    sourcesPresent: "1",
    ...DEFAULTS,
    ...shown,
  });
  for (const name of data.enabledSources) params.append("enabledSources", name);
  for (const name of data.removeUnavailable) params.append("removeUnavailable", name);
  for (const name of enabled) params.append("enabledEnginesWas", name);
  for (const name of disabled) params.append("disabledEnginesWas", name);
  return params;
};
const event = (data = values, shown: Shown = {}) =>
  ({
    locals: { member: { token: "synthetic-session" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.example/settings/search", { method: "POST", body: body(data, shown) }),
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
  test("save sends only the defaults changed on the page, with what it showed for them", async () => {
    expect(await actions.save?.(event())).toEqual({ saved: true });
    expect(setPreferences).toHaveBeenCalledWith(
      "synthetic-session",
      {
        searchCategory: "news",
        searchLanguage: "fr",
        searchFreshness: "month",
        searchSafeSearch: 0,
        was: { searchCategory: "web", searchLanguage: "default", searchFreshness: "anytime", searchSafeSearch: 1 },
      },
      expect.any(AbortSignal),
    );
    const { category: categoryWas, language: languageWas, freshness: freshnessWas } = values;
    const shown = { categoryWas, languageWas, freshnessWas };
    await actions.save?.(event(values, shown));
    expect(setPreferences.mock.lastCall?.[1]).toEqual({ searchSafeSearch: 0, was: { searchSafeSearch: 1 } });
    expect(await actions.save?.(event(values, { ...shown, safeSearchWas: "0" }))).toEqual({ saved: true });
    expect(setPreferences).toHaveBeenCalledTimes(2);
  });
  test("a default changed since the page was opened says so and keeps the edits", async () => {
    setPreferences.mockResolvedValue({ ok: false, code: "prefs.conflict" });
    for (const action of [actions.save, actions.restore])
      expect(await action?.(event())).toMatchObject({ status: 409, data: { values } });
  });
  test("save and restore failures preserve submitted edits and refusal status", async () => {
    setPreferences.mockResolvedValue({ ok: false, code: "privacy.unavailable" });
    for (const action of [actions.save, actions.restore]) {
      expect(await action?.(event())).toMatchObject({
        status: 503,
        data: { values, error: expect.any(String) as unknown },
      });
    }
  });
  test("restore takes the member's own search choices away, and nothing else", async () => {
    expect(await actions.restore?.(event())).toEqual({ restored: true });
    expect(setPreferences).toHaveBeenCalledWith(
      "synthetic-session",
      {
        reset: [
          "searchCategory",
          "searchLanguage",
          "searchFreshness",
          "searchSafeSearch",
          "searchEnabledEngines",
          "searchDisabledEngines",
        ],
        was: {
          searchCategory: "web",
          searchLanguage: "default",
          searchFreshness: "anytime",
          searchSafeSearch: 1,
          searchEnabledEngines: [],
          searchDisabledEngines: [],
        },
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
      capabilities: null,
    });
  });
  test("preserves unavailable saved overrides and removes them only when explicitly checked", async () => {
    const shown = { enabled: ["gone"], disabled: ["old"] };
    expect(await actions.save?.(event(values, shown))).toEqual({ saved: true });
    const kept: unknown = setPreferences.mock.calls[0]?.[1];
    expect(kept).not.toHaveProperty("searchEnabledEngines");
    expect(kept).not.toHaveProperty("searchDisabledEngines");
    expect(await actions.save?.(event({ ...values, removeUnavailable: ["gone"] }, shown))).toEqual({ saved: true });
    expect(setPreferences.mock.calls[1]?.[1]).toMatchObject({
      searchEnabledEngines: [],
      was: { searchEnabledEngines: ["gone"] },
    });
  });
  test("allows an intentional all-off choice and refuses forged catalog names", async () => {
    expect(await actions.save?.(event({ ...values, enabledSources: [] }))).toEqual({ saved: true });
    expect(setPreferences.mock.calls[0]?.[1]).toMatchObject({
      searchDisabledEngines: ["brave"],
      was: { searchDisabledEngines: [] },
    });
    expect(await actions.save?.(event({ ...values, enabledSources: ["not-loaded"] }))).toMatchObject({ status: 400 });
    expect(setPreferences).toHaveBeenCalledTimes(1);
  });
  test("saves more sources for a category than one search asks, and checks the date against the ones it asks", async () => {
    const names = Array.from({ length: MAX_SEARCH_SOURCES + 1 }, (_, index) => `source ${index}`);
    const dated = (which: number) =>
      capabilities.mockResolvedValue({
        ...{ ok: true, categories: ["web"], media: false, languages: [], freshness: ["anytime", "month"] },
        ...{ safeSearch: [1], defaultSafeSearch: 1 },
        engines: names.map((name, index) => ({
          ...{ name, categories: ["web"], languages: [], language: false, safeSearch: true, paging: true },
          ...{ freshness: index === which, defaultEnabled: false, available: true },
        })),
      });
    const all = { ...values, category: "web", language: "default", safeSearch: "1", freshness: "anytime" };
    // The order of the catalog counts, not that of the form.
    const chosen = { ...all, enabledSources: names.toReversed() };
    const saved = { searchEnabledEngines: names, was: { searchEnabledEngines: ["gone"] } };
    dated(MAX_SEARCH_SOURCES);
    const remove = { removeUnavailable: ["gone"] };
    expect(await actions.save?.(event({ ...chosen, ...remove }, { enabled: ["gone"] }))).toEqual({ saved: true });
    expect(setPreferences.mock.lastCall?.[1]).toEqual(saved);
    expect(await actions.save?.(event({ ...chosen, freshness: "month" }))).toMatchObject({
      status: 400,
      data: { error: expect.stringContaining("Date filters are unavailable") as unknown },
    });
    expect(setPreferences).toHaveBeenCalledTimes(1);
    dated(MAX_SEARCH_SOURCES - 1);
    expect(await actions.save?.(event({ ...chosen, freshness: "month" }))).toEqual({ saved: true });
  });
  test("date defaults are checked against selected sources, including default-off opt-ins", async () => {
    const current = (await capabilities()) as { engines: readonly Record<string, unknown>[] };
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
      data: { error: expect.stringContaining("Date filters") as unknown },
    });
    expect(await actions.save?.(event({ ...values, enabledSources: [] }))).toEqual({ saved: true });
  });
});
