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

test("grants nothing a test did not say the member granted", async () => {
  const { call } = fakeCore({ manifest });
  expect(await call("sh.unset.plugin.notify", { text: "hi" })).toEqual({ ok: false, error: "denied" });
});

test("a call with nothing to say answers an empty object", async () => {
  const { call } = fakeCore({ manifest, granted: manifest.operations });
  const empty = { ok: true, value: {} } as const;
  expect(await call("sh.unset.plugin.notify", { text: "hi" })).toStrictEqual(empty);
  expect(await call("sh.unset.plugin.storage.write", { key: "a", value: { n: 1 } })).toStrictEqual(empty);
});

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
  const fake = fakeCore({ manifest, granted: manifest.operations });
  await fake.call("sh.unset.plugin.storage.write", { key: "a", value: { n: 1 } });
  const big = { text: "x".repeat(LIMITS.storedBytes) };
  expect(await fake.call("sh.unset.plugin.storage.write", { key: "a", value: big })).toEqual({
    ok: false,
    error: "too_large",
  });
  expect(fake.stored.get("a")).toEqual({ n: 1 });
});

test("fills in options the member never set", async () => {
  const { call } = fakeCore({ manifest, granted: manifest.operations });
  expect(await call("sh.unset.plugin.settings.read", {})).toEqual({ ok: true, value: { values: { tone: "calm" } } });
});

test("keeps the plugin's bookmarks: one per record or place, newest first, removed by key", async () => {
  const marking = parseManifest({
    ...(manifest as object),
    operations: ["sh.unset.plugin.bookmark.add", "sh.unset.plugin.bookmark.list", "sh.unset.plugin.bookmark.remove"],
  });
  if ("refused" in marking) throw new Error(marking.why);
  const { call } = fakeCore({ manifest: marking, granted: marking.operations });
  const post = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/3l";
  const first = await call("sh.unset.plugin.bookmark.add", { subject: post });
  expect(await call("sh.unset.plugin.bookmark.add", { subject: post })).toEqual(first);
  const place = await call("sh.unset.plugin.bookmark.add", { href: "list?id=7" });
  if (!first.ok || !place.ok) throw new Error("not saved");
  const key = (first.value as { key: string }).key;
  expect(key).toMatch(/^[a-z2-7]{32}$/);
  const listed = await call("sh.unset.plugin.bookmark.list", {});
  expect(listed.ok && (listed.value as { bookmarks: { href?: string }[] }).bookmarks.map((b) => b.href)).toEqual([
    "list?id=7",
    undefined,
  ]);
  expect(await call("sh.unset.plugin.bookmark.remove", { key })).toEqual({ ok: true, value: {} });
  expect(await call("sh.unset.plugin.bookmark.remove", { key })).toEqual({ ok: false, error: "not_found" });
  expect(await call("sh.unset.plugin.bookmark.add", { href: "a b" })).toEqual({ ok: false, error: "invalid" });
  for (let i = 3; i < LIMITS.bookmarksPerHour; i++) await call("sh.unset.plugin.bookmark.add", { subject: post });
  expect(await call("sh.unset.plugin.bookmark.add", { subject: post })).toEqual({ ok: false, error: "rate_limited" });
});
