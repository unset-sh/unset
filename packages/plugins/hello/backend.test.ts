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

test("tells the member that their profile has changed only when they set it to", async () => {
  const changed = { $type: "sh.unset.plugin.event.profileChanged", at: "2026-12-08T01:02:03.000Z" };
  const off = fakeCore({ manifest, granted: manifest.operations });
  expect(await backend(changed, off.core)).toEqual({ told: false });
  expect(off.notices).toEqual([]);
  const on = fakeCore({ manifest, granted: manifest.operations, settings: { tell: true } });
  expect(await backend(changed, on.core)).toEqual({ told: true });
  expect(on.notices).toEqual([{ text: "Your profile has changed." }]);
});

test("gets the member's last name when several saves arrive as one event", async () => {
  const profile = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", displayName: "Ada" };
  const fake = fakeCore({ manifest, granted: manifest.operations, settings: { tell: true }, profile });
  for (const name of ["Grace", "Edith"]) profile.displayName = name;
  const changed = { $type: "sh.unset.plugin.event.profileChanged", at: "2026-12-08T01:02:03.000Z" };
  expect(await backend(changed, fake.core)).toEqual({ told: true });
  expect(fake.notices).toHaveLength(1);
  expect(await backend({}, fake.core)).toMatchObject({ greeting: "Hello, Edith!" });
});
