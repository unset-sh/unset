import { expect, test } from "bun:test";
import { parseSettingValues, type Setting, settingValues } from "./index.ts";

const settings: readonly Setting[] = [
  { key: "digest", label: "Daily digest", kind: "toggle" },
  { key: "greeting", label: "Greeting", kind: "text", maxLength: 5 },
  { key: "tone", label: "Tone", kind: "choice", choices: ["Warm", "Plain"] },
];

test("a setting never set, or stored with a value that no longer fits, has its default", () => {
  expect(settingValues(settings, undefined)).toEqual({ digest: false, greeting: "", tone: "Warm" });
  expect(settingValues(settings, { digest: true, greeting: "toolong", tone: "Loud", gone: 1 })).toEqual({
    digest: true,
    greeting: "",
    tone: "Warm",
  });
});

test("values a member sends must each fit their setting, and name only settings the plugin has", () => {
  expect(parseSettingValues(settings, { digest: true, tone: "Plain" })).toEqual({
    ok: true,
    values: { digest: true, greeting: "", tone: "Plain" },
  });
  expect(parseSettingValues(settings, { greeting: "hello!" })).toEqual({ ok: false, refused: "greeting" });
  expect(parseSettingValues(settings, { digest: "yes" })).toEqual({ ok: false, refused: "digest" });
  expect(parseSettingValues(settings, { tone: "Loud" })).toEqual({ ok: false, refused: "tone" });
  expect(parseSettingValues(settings, { other: true })).toEqual({ ok: false, refused: "other" });
  expect(parseSettingValues(settings, { greeting: "a\nb" })).toEqual({ ok: false, refused: "greeting" });
  expect(parseSettingValues(settings, [])).toEqual({ ok: false, refused: "values" });
});
