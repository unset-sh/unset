import { messageOf } from "#lib/errors/index.ts";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";

const { notificationSettings, setNotificationSettings } = vi.hoisted(() => ({
  notificationSettings: vi.fn(),
  setNotificationSettings: vi.fn(),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { notificationSettings, setNotificationSettings } }),
}));

const SOURCES = [
  { source: "security", locked: true, show: true, badge: true },
  { source: "people", locked: false, show: true, badge: true },
  { source: "plugin:hello", locked: false, show: true, badge: true, plugin: { name: "hello", title: "Hello" } },
];
const locals = { member: { token: "synthetic-session" }, deadline: AbortSignal.timeout(5000) };
const URL_OF = new URL("https://unset.example/settings/notifications");
const post = (entries: [string, string][], url = URL_OF) =>
  ({
    locals,
    url,
    cookies: { get: () => undefined, delete: () => undefined },
    request: new Request("https://unset.example/settings/notifications", {
      method: "POST",
      body: new URLSearchParams(entries),
    }),
  }) as unknown as Parameters<NonNullable<typeof actions.save>>[0];

describe("notification settings page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    notificationSettings.mockResolvedValue({ ok: true, sources: SOURCES, old: false });
    setNotificationSettings.mockResolvedValue({ ok: true, sources: SOURCES, old: false });
  });

  test("lists the senders the API returns", async () => {
    const data = await load({ locals, url: URL_OF, cookies: {} } as unknown as Parameters<typeof load>[0]);
    expect(data).toEqual({ sources: SOURCES, part: null, old: false, error: null, signInAgain: false });
  });

  test("a failed load shows the problem, never an empty list", async () => {
    notificationSettings.mockResolvedValue({ ok: false, code: "notifications.unavailable" });
    const data = await load({ locals, url: URL_OF, cookies: { get: () => undefined } } as unknown as Parameters<
      typeof load
    >[0]);
    expect(data).toMatchObject({ sources: null });
    expect((data as { error: string }).error).toMatch(/could not be read/);
  });

  test("a save sends only the senders changed", async () => {
    const result = await actions.save?.(
      post([
        ["source", "people"],
        ["was:people", "11"],
        ["show:people", "on"],
        ["badge:people", "on"],
        ["source", "plugin:hello"],
        ["was:plugin:hello", "11"],
        ["show:plugin:hello", "on"],
      ]),
    );
    expect(setNotificationSettings).toHaveBeenCalledWith("synthetic-session", locals.deadline, [
      { source: "plugin:hello", badge: false },
    ]);
    expect(result).toEqual({ saved: true, sources: SOURCES, part: null, old: false });
  });

  test("a sender hidden while the member's server is away comes back as hidden and not saved yet", async () => {
    const people = { source: "people", locked: false, show: false, badge: true, chosen: true, saving: true };
    setNotificationSettings.mockResolvedValue({ ok: true, sources: [people], old: true });
    const result = await actions.save?.(
      post([
        ["source", "people"],
        ["was:people", "11"],
        ["badge:people", "on"],
      ]),
    );
    expect(result).toEqual({ saved: true, sources: [people], part: null, old: true });
  });

  test("nothing changed saves nothing", async () => {
    expect(
      await actions.save?.(
        post([
          ["source", "people"],
          ["was:people", "11"],
          ["show:people", "on"],
          ["badge:people", "on"],
        ]),
      ),
    ).toEqual({ saved: true });
    expect(setNotificationSettings).not.toHaveBeenCalled();
  });

  test("a form naming security is refused before the API", async () => {
    const result = await actions.save?.(
      post([
        ["source", "security"],
        ["was:security", "11"],
      ]),
    );
    expect(result).toMatchObject({ status: 400 });
    expect(setNotificationSettings).not.toHaveBeenCalled();
  });

  test("a choice changed elsewhere since the page was drawn is refused, and the page shows the present one", async () => {
    const people = { source: "people", locked: false, show: false, badge: true, chosen: true };
    notificationSettings.mockResolvedValue({ ok: true, sources: [people], old: false });
    setNotificationSettings.mockResolvedValue({ ok: false, code: "notifications.settings_conflict" });
    const result = await actions.save?.(
      post([
        ["source", "people"],
        ["was:people", "10"],
        ["reset:people", "on"],
      ]),
    );
    expect(setNotificationSettings).toHaveBeenCalledWith("synthetic-session", locals.deadline, [
      { source: "people", reset: true, was: { show: true, badge: false } },
    ]);
    expect(result).toMatchObject({ status: 409, data: { sources: [people], old: false } });
  });

  test("a save the full list has no room for says so", async () => {
    setNotificationSettings.mockResolvedValue({ ok: false, code: "notifications.settings_full" });
    const result = await actions.save?.(
      post([
        ["source", "people"],
        ["was:people", "11"],
      ]),
    );
    expect(result).toMatchObject({ status: 422, data: { error: messageOf("notifications.settings_full") } });
  });

  test("a save from a sign-in older than the settings permission offers a fresh sign-in", async () => {
    setNotificationSettings.mockResolvedValue({ ok: false, code: "notifications.renew_sign_in" });
    const result = await actions.save?.(
      post([
        ["source", "people"],
        ["was:people", "11"],
      ]),
    );
    expect(result).toMatchObject({ status: 403, data: { signInAgain: true } });
  });

  describe("with more senders than one form can carry", () => {
    const community = (n: number) => ({
      source: `community:did:plc:${String.fromCharCode(97 + Math.floor(n / 26), 97 + (n % 26)).padEnd(24, "z")}`,
      locked: false,
      show: true,
      badge: true,
    });
    const many = [...SOURCES.slice(0, 2), ...Array.from({ length: 250 }, (_, n) => community(n))];
    const asked = (n: number) => new URL(`?at=${encodeURIComponent(community(n).source)}`, URL_OF);
    const third = { from: 201, to: 251, total: 251, next: null };

    test("a page from before they came in parts is told to reload, and nothing is saved", async () => {
      const entries = many.slice(1, 102).flatMap(({ source }): [string, string][] => [
        ["source", source],
        [`was:${source}`, "11"],
      ]);
      expect(await actions.save?.(post(entries))).toMatchObject({ data: { error: messageOf("http.page_outdated") } });
      expect(setNotificationSettings).not.toHaveBeenCalled();
    });

    test("only the senders drawn are copied for the page, each with the fields it may have", async () => {
      const copied: string[] = [];
      const watched = many.map((sender) => ({
        ...sender,
        unnamed: "stays on the server",
        get show() {
          copied.push(sender.source);
          return sender.show;
        },
      }));
      notificationSettings.mockResolvedValue({ ok: true, sources: watched, old: false });
      expect(await load({ locals, url: asked(230), cookies: {} } as never)).toMatchObject({ part: third });
      expect(copied).toEqual(many.slice(201).map(({ source }) => source));
      const data = await load({ locals, url: asked(230), cookies: {} } as never);
      expect((data as { sources: object[] }).sources).toEqual(many.slice(201));
    });

    test("the part with the sender asked for is drawn, by a save and a conflict too", async () => {
      notificationSettings.mockResolvedValue({ ok: true, sources: many, old: false });
      setNotificationSettings.mockResolvedValue({ ok: true, sources: many, old: false });
      const drawn = { part: third, sources: many.slice(201) };
      expect(await load({ locals, url: asked(230), cookies: {} } as never)).toMatchObject(drawn);
      const { source } = community(230);
      const entries: [string, string][] = [
        ["source", source],
        [`was:${source}`, "11"],
        [`show:${source}`, "on"],
      ];
      expect(await actions.save?.(post(entries, asked(230)))).toMatchObject({ saved: true, ...drawn });
      setNotificationSettings.mockResolvedValue({ ok: false, code: "notifications.settings_conflict" });
      expect(await actions.save?.(post(entries, asked(230)))).toMatchObject({ status: 409, data: drawn });
    });
  });
});
