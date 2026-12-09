import { expect, test } from "bun:test";
import { CORE_VERSION, LIMITS, parseManifest } from "@unset-sh/plugin-contract";
import { fakeCore } from "./testing.ts";

const manifest = parseManifest({
  $type: "sh.unset.plugin.manifest",
  name: "sample",
  version: "1.0.0",
  author: "did:web:example.com",
  core: `^${CORE_VERSION}`,
  title: "Sample",
  description: "A sample.",
  operations: ["sh.unset.plugin.storage.write", "sh.unset.plugin.settings.read", "sh.unset.plugin.notify"],
  settings: [{ key: "tone", label: "Tone", kind: "choice", choices: ["calm", "bold"] }],
  backend: "backend.js",
  ui: "ui.html",
});
if ("refused" in manifest) throw new Error(manifest.why);

test("answers as Core does: undeclared, denied, invalid", async () => {
  const { call } = fakeCore({ manifest, granted: ["sh.unset.plugin.storage.write"] });
  expect(await call("sh.unset.plugin.profile.read", {})).toEqual({ ok: false, error: "undeclared" });
  expect(await call("sh.unset.plugin.notify", { text: "hi" })).toEqual({ ok: false, error: "denied" });
  expect(await call("sh.unset.plugin.storage.write", { key: "no spaces", value: {} })).toEqual({
    ok: false,
    error: "invalid",
  });
});

test("refuses a write past the stored limit and keeps the earlier value", async () => {
  const fake = fakeCore({ manifest });
  await fake.call("sh.unset.plugin.storage.write", { key: "a", value: { n: 1 } });
  const big = { text: "x".repeat(LIMITS.storedBytes) };
  expect(await fake.call("sh.unset.plugin.storage.write", { key: "a", value: big })).toEqual({
    ok: false,
    error: "too_large",
  });
  expect(fake.stored.get("a")).toEqual({ n: 1 });
});

test("fills in options the member never set", async () => {
  const { call } = fakeCore({ manifest });
  expect(await call("sh.unset.plugin.settings.read", {})).toEqual({ ok: true, value: { values: { tone: "calm" } } });
});
