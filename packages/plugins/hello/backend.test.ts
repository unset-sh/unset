import { expect, test } from "bun:test";
import { parseManifest } from "@unset-sh/plugin-contract";
import { fakeCore } from "@unset-sh/plugin-sdk/testing";
import backend from "./backend.js";

const manifest = parseManifest(await Bun.file(new URL("manifest.json", import.meta.url)).json());
if ("refused" in manifest) throw new Error(`manifest refused: ${manifest.refused}`);

test("greets the member by name and counts the greetings", async () => {
  const fake = fakeCore({ manifest });
  expect(await backend({}, fake.core)).toEqual({ greeting: "Hello, Ada!", times: 1, lastHourly: null });
  expect(await backend({}, fake.core)).toMatchObject({ times: 2 });
  expect(fake.stored.get("greetings")).toEqual({ times: 2 });
});

test("notes the hour it ran, and shows it on the next greeting", async () => {
  const fake = fakeCore({ manifest });
  const at = "2026-12-09T03:00:00.000Z";
  expect(await backend({ $type: "sh.unset.plugin.event.hourly", at }, fake.core)).toEqual({ saved: true });
  expect(await backend({}, fake.core)).toMatchObject({ lastHourly: at });
});

test("says why when the member did not grant reading their profile", async () => {
  const fake = fakeCore({ manifest, granted: manifest.operations.filter((o) => o !== "sh.unset.plugin.profile.read") });
  expect(await backend({}, fake.core)).toEqual({ greeting: null, refused: "denied" });
});

test("sends a notice on request", async () => {
  const fake = fakeCore({ manifest });
  expect(await backend({ action: "notice" }, fake.core)).toEqual({ notice: "sent" });
  expect(fake.notices).toEqual([{ text: "Hello from the Hello plugin." }]);
});

test("saves a place in its page to the member's bookmarks on request", async () => {
  const fake = fakeCore({ manifest });
  expect(await backend({ action: "bookmark" }, fake.core)).toEqual({ bookmark: "saved" });
  expect([...fake.bookmarks.values()]).toMatchObject([{ href: "greeting" }]);
  const refused = fakeCore({ manifest, granted: [] });
  expect(await backend({ action: "bookmark" }, refused.core)).toEqual({ bookmark: null, refused: "denied" });
});
