import { expect, test } from "bun:test";
import { type Manifest, parseManifest } from "./index.ts";

test("a manifest names an exact version, this Core contract, known operations and files inside the package", () => {
  const valid: Manifest = {
    name: "notes",
    version: "1.2.3",
    core: 1,
    title: "Notes",
    description: "Keeps notes.",
    operations: ["profile.read@1"],
    backend: "backend.js",
    ui: "ui.html",
  };
  expect(parseManifest(valid)).toEqual(valid);
  expect(parseManifest({ ...valid, version: "^1.2.3" })).toEqual({ refused: "version" });
  expect(parseManifest({ ...valid, core: 2 })).toEqual({ refused: "core" });
  expect(parseManifest({ ...valid, operations: ["account.delete@1"] })).toEqual({ refused: "operations" });
  expect(parseManifest({ ...valid, backend: "../api/main.js" })).toEqual({ refused: "backend" });
  expect(parseManifest({ ...valid, ui: "ui.js" })).toEqual({ refused: "ui" });
  expect(parseManifest({ ...valid, title: "A\nB" })).toEqual({ refused: "title" });
  expect(parseManifest({ ...valid, name: "Notes!" })).toEqual({ refused: "name" });
});
