// The options form is saved to the installation it was drawn for, never to the one there when it is sent.
import { expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import { actions } from "./+page.server.ts";

const { pluginSettings, savePluginSettings } = vi.hoisted(() => ({
  pluginSettings: vi.fn(),
  savePluginSettings: vi.fn(),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { pluginSettings, savePluginSettings } }),
}));

const send = (fields: Record<string, string>) =>
  actions.settings({
    params: { name: "hello" },
    locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.test/plugins/hello", { method: "POST", body: new URLSearchParams(fields) }),
  } as unknown as Parameters<typeof actions.settings>[0]);

const now = {
  ok: true,
  settings: [{ key: "digest", label: "Daily digest", kind: "toggle" }],
  values: { digest: false },
  version: "8",
};

test("an options form names the installation it was opened with, though another is there now", async () => {
  pluginSettings.mockResolvedValue(now);
  savePluginSettings.mockResolvedValue({ ok: false, code: "plugins.settings_changed" });
  expect(await send({ "form:installation": "7", "setting:digest": "on" })).toMatchObject({
    status: 409,
    data: { settingsError: messageOf("plugins.settings_changed") },
  });
  expect(savePluginSettings).toHaveBeenCalledWith("t", "hello", "7", { digest: true }, expect.anything());
});

test("an options form that names no installation is refused, and nothing is sent", async () => {
  savePluginSettings.mockClear();
  pluginSettings.mockResolvedValue(now);
  expect(await send({ "setting:digest": "on" })).toMatchObject({ status: 409 });
  expect(savePluginSettings).not.toHaveBeenCalled();
});

test("a form drawn before the fields had these names is refused, never saved as if its boxes were unticked", async () => {
  savePluginSettings.mockClear();
  pluginSettings.mockResolvedValue(now);
  expect(await send({ version: "8", digest: "on" })).toMatchObject({
    status: 409,
    data: { settingsError: messageOf("plugins.settings_changed") },
  });
  expect(savePluginSettings).not.toHaveBeenCalled();
});

test("that form is refused too when the plugin's own settings are named version and installation", async () => {
  savePluginSettings.mockClear().mockResolvedValue({ ok: true });
  pluginSettings.mockResolvedValue({
    ...now,
    settings: [
      { key: "version", label: "Version", kind: "toggle" },
      { key: "installation", label: "Installation", kind: "text", maxLength: 20 },
      ...now.settings,
    ],
    values: { version: false, installation: "8", digest: false },
  });
  // As it was drawn: the hidden `version`, each setting under its bare key, and nothing for the box left unticked.
  expect(await send({ version: "7", installation: "8", digest: "on" })).toMatchObject({
    status: 409,
    data: { settingsError: messageOf("plugins.settings_changed") },
  });
  expect(savePluginSettings).not.toHaveBeenCalled();
});
