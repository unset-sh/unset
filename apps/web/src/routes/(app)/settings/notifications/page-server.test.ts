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
const post = (entries: [string, string][]) =>
  ({
    locals,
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
    const data = await load({ locals, cookies: {} } as unknown as Parameters<typeof load>[0]);
    expect(data).toEqual({ sources: SOURCES, old: false, error: null, signInAgain: false });
  });

  test("a failed load shows the problem, never an empty list", async () => {
    notificationSettings.mockResolvedValue({ ok: false, code: "notifications.unavailable" });
    const data = await load({ locals, cookies: { get: () => undefined } } as unknown as Parameters<typeof load>[0]);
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
    expect(result).toEqual({ saved: true, sources: SOURCES, old: false });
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
    expect(result).toEqual({ saved: true, sources: [people], old: true });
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
});
