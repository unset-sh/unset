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
const values = { category: "news", language: "fr", freshness: "month", safeSearch: "0" };
const event = (data = values) =>
  ({
    locals: { member: { token: "synthetic-session" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.example/settings/search", { method: "POST", body: new URLSearchParams(data) }),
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
      engines: [{ categories: ["web", "news"], freshness: true }],
    });
    setPreferences.mockResolvedValue({ ok: true });
  });
  test("save patches only the four search fields with numeric zero", async () => {
    expect(await actions.save?.(event())).toEqual({ saved: true });
    expect(setPreferences).toHaveBeenCalledWith(
      "synthetic-session",
      { searchCategory: "news", searchLanguage: "fr", searchFreshness: "month", searchSafeSearch: 0 },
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
      { searchCategory: "web", searchLanguage: "default", searchFreshness: "anytime", searchSafeSearch: 1 },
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
});
