import { expect, test } from "bun:test";
import { type Manifest, parseManifest } from "./index.ts";

const valid: Manifest = {
  $type: "sh.unset.plugin.manifest",
  name: "notes",
  version: "1.2.3",
  author: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
  core: "^2.0.0",
  title: "Notes",
  description: "Keeps notes.",
  operations: ["sh.unset.plugin.profile.read"],
  backend: "backend.js",
  ui: "ui.html",
};

test("a manifest names an exact version, its author, the Core it runs on, known operations and its files", () => {
  expect(parseManifest(valid)).toEqual(valid);
  expect(parseManifest({ ...valid, $type: undefined })).toEqual({ refused: "$type" });
  expect(parseManifest({ ...valid, version: "^1.2.3" })).toEqual({ refused: "version" });
  expect(parseManifest({ ...valid, author: "alice" })).toEqual({ refused: "author" });
  expect(parseManifest({ ...valid, core: "^1.0.0" })).toEqual({ refused: "core" });
  expect(parseManifest({ ...valid, core: "not a range" })).toEqual({ refused: "core" });
  expect(parseManifest({ ...valid, operations: ["sh.unset.account.delete"] })).toEqual({ refused: "operations" });
  expect(parseManifest({ ...valid, operations: ["profile.read@1"] })).toEqual({ refused: "operations" });
  expect(parseManifest({ ...valid, backend: "../api/main.js" })).toEqual({ refused: "backend" });
  expect(parseManifest({ ...valid, ui: "ui.js" })).toEqual({ refused: "ui" });
  expect(parseManifest({ ...valid, title: "A\nB" })).toEqual({ refused: "title" });
  expect(parseManifest({ ...valid, title: "x".repeat(41) })).toEqual({ refused: "title" });
  expect(parseManifest({ ...valid, name: "Notes!" })).toEqual({ refused: "name" });
});

test("the core range takes in this Core's version", () => {
  for (const core of ["2", "^2.0.0", ">=2.0.0 <3.0.0", "2.x"])
    expect(parseManifest({ ...valid, core })).toEqual({ ...valid, core });
});

test("an operation named twice is granted once", () => {
  const twice = ["sh.unset.plugin.profile.read", "sh.unset.plugin.profile.read"] as const;
  expect(parseManifest({ ...valid, operations: twice })).toEqual(valid);
});
