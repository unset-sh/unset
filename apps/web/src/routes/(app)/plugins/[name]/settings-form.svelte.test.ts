// The options form as it is drawn, sent through the action that saves it: whatever a plugin calls its settings, each
// arrives as what the member chose, beside the fields that are the form's own.
import { render, screen } from "@testing-library/svelte";
import type { Setting } from "@unset-sh/plugin-contract";
import { beforeEach, expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import PluginSettingsForm from "#lib/plugins/plugin-settings-form.svelte";
import { INSTALLATION_FIELD } from "#lib/plugins/settings-fields.ts";
import { actions } from "./+page.server.ts";

const { pluginSettings, savePluginSettings } = vi.hoisted(() => ({
  pluginSettings: vi.fn(),
  savePluginSettings: vi.fn(),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("$app/server", () => ({ getRequestEvent: () => undefined }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { pluginSettings, savePluginSettings } }),
}));
beforeEach(() => {
  savePluginSettings.mockReset().mockResolvedValue({ ok: true });
});

const draw = (settings: readonly Setting[], values: Record<string, boolean | string>) => {
  pluginSettings.mockResolvedValue({ ok: true, settings, values, version: "7" });
  const { container } = render(PluginSettingsForm, {
    props: { title: "Notes", settings, values, version: "7", saved: false, error: null },
  });
  return container.querySelector("form") as HTMLFormElement;
};
const send = (form: HTMLFormElement) =>
  actions.settings({
    params: { name: "notes" },
    locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: { formData: () => Promise.resolve(new FormData(form)) },
  } as unknown as Parameters<typeof actions.settings>[0]);

/** Names a plugin may give a setting, and the form gave its own field once. */
const OWN = ["version", "installation"];

test("the form's one field of its own is the installation's, a name no setting can have (settings-fields.bun.test.ts)", () => {
  const hidden = [...draw([], {}).querySelectorAll<HTMLInputElement>('input[type="hidden"]')];
  expect(hidden.map(({ name }) => name)).toEqual([INSTALLATION_FIELD]);
});

test.each(OWN.flatMap((key) => [true, false].map((on) => [key, on] as const)))(
  "a toggle named %s is saved as %s",
  async (key, on) => {
    const form = draw([{ key, label: "Mine", kind: "toggle" }], { [key]: !on });
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Mine" }).checked = on;
    expect(await send(form)).toEqual({ settingsSaved: true });
    expect(savePluginSettings).toHaveBeenCalledWith("t", "notes", "7", { [key]: on }, expect.anything());
  },
);

test.each(OWN)("a text and a choice named %s are saved as typed and chosen", async (key) => {
  const text = draw([{ key, label: "Mine", kind: "text", maxLength: 20 }], { [key]: "2.0" });
  expect(await send(text)).toEqual({ settingsSaved: true });
  expect(savePluginSettings).toHaveBeenLastCalledWith("t", "notes", "7", { [key]: "2.0" }, expect.anything());
  const choice = draw([{ key, label: "Which", kind: "choice", choices: ["one", "two"] }], { [key]: "two" });
  expect(await send(choice)).toEqual({ settingsSaved: true });
  expect(savePluginSettings).toHaveBeenLastCalledWith("t", "notes", "7", { [key]: "two" }, expect.anything());
});

test.each(OWN)("with a setting named %s, an installation changed since is still refused", async (key) => {
  const form = draw([{ key, label: "Mine", kind: "text", maxLength: 20 }], { [key]: "8" });
  // Another is there now, and what was typed is its version.
  savePluginSettings.mockImplementation((_token, _name, version) =>
    Promise.resolve(version === "8" ? { ok: true } : { ok: false, code: "plugins.settings_changed" }),
  );
  expect(await send(form)).toMatchObject({
    status: 409,
    data: { settingsError: messageOf("plugins.settings_changed") },
  });
  expect(savePluginSettings).toHaveBeenCalledWith("t", "notes", "7", { [key]: "8" }, expect.anything());
});

test("a choice the form left out is not sent as the first one", async () => {
  const form = draw([{ key: "tone", label: "Tone", kind: "choice", choices: ["calm", "bold"] }], { tone: "bold" });
  form.querySelector("select")?.remove();
  await send(form);
  // The API refuses it: no choice is empty.
  expect(savePluginSettings).toHaveBeenCalledWith("t", "notes", "7", { tone: "" }, expect.anything());
});
