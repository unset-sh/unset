// Run by Bun, as Core reads a manifest there.
import { expect, test } from "bun:test";
import { parseManifest } from "@unset-sh/plugin-contract";
import { INSTALLATION_FIELD } from "./settings-fields.ts";

const manifest = {
  $type: "sh.unset.plugin.manifest",
  name: "notes",
  version: "1.0.0",
  author: "did:web:unset.sh",
  core: "^3.0.0",
  title: "Notes",
  description: "Keeps notes.",
  operations: ["sh.unset.plugin.settings.read"],
  backend: "backend.js",
  ui: "ui.html",
};

test("no setting can have the name of the form's own field, though one may be called installation", () => {
  const named = (key: string) => parseManifest({ ...manifest, settings: [{ key, label: "Mine", kind: "toggle" }] });
  expect(named("installation")).toMatchObject({ settings: [{ key: "installation" }] });
  expect(named(INSTALLATION_FIELD)).toMatchObject({ refused: "settings[0]" });
});
