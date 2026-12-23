import { expect, test } from "bun:test";
import { parseManifest } from "@unset-sh/plugin-contract";
import { fakeCore } from "@unset-sh/plugin-sdk/testing";
import backend from "./backend.js";

const manifest = parseManifest(await Bun.file(new URL("manifest.json", import.meta.url)).json());
if ("refused" in manifest) throw new Error(`manifest refused: ${manifest.refused}`);

test("greets the member by name and counts the greetings", async () => {
  const fake = fakeCore({ manifest, granted: manifest.operations });
  expect(await backend({}, fake.core)).toEqual({ greeting: "Hello, Ada!", times: 1 });
  expect(await backend({}, fake.core)).toMatchObject({ times: 2 });
  expect(fake.stored.get("greetings")).toEqual({ times: 2 });
});

test("says why when the member did not grant reading their profile", async () => {
  const fake = fakeCore({ manifest, granted: manifest.operations.filter((o) => o !== "sh.unset.plugin.profile.read") });
  expect(await backend({}, fake.core)).toEqual({ greeting: null, refused: "denied" });
});

test("sends a notice on request", async () => {
  const fake = fakeCore({ manifest, granted: manifest.operations });
  expect(await backend({ action: "notice" }, fake.core)).toEqual({ notice: "sent" });
  expect(fake.notices).toEqual([{ text: "Hello from the Hello plugin." }]);
});

test("saves the member's own page to the member's bookmarks on request", async () => {
  const fake = fakeCore({ manifest, granted: manifest.operations });
  expect(await backend({ action: "bookmark" }, fake.core)).toEqual({ bookmark: "saved" });
  expect([...fake.bookmarks]).toEqual(["at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.actor.page/self"]);
  const refused = fakeCore({ manifest, granted: [] });
  expect(await backend({ action: "bookmark" }, refused.core)).toEqual({ bookmark: null, refused: "denied" });
});
