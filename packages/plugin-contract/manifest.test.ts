import { expect, test } from "bun:test";
import { ignoredFields, type Manifest, parseManifest } from "./index.ts";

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
  expect(parseManifest({ ...valid, $type: undefined })).toMatchObject({ refused: "$type" });
  expect(parseManifest({ ...valid, version: "^1.2.3" })).toMatchObject({ refused: "version" });
  expect(parseManifest({ ...valid, author: "alice" })).toMatchObject({ refused: "author" });
  expect(parseManifest({ ...valid, core: "^1.0.0" })).toMatchObject({ refused: "core" });
  expect(parseManifest({ ...valid, core: "not a range" })).toMatchObject({ refused: "core" });
  expect(parseManifest({ ...valid, operations: ["sh.unset.account.delete"] })).toMatchObject({ refused: "operations" });
  expect(parseManifest({ ...valid, operations: ["profile.read@1"] })).toMatchObject({ refused: "operations" });
  expect(parseManifest({ ...valid, backend: "../api/main.js" })).toMatchObject({ refused: "backend" });
  expect(parseManifest({ ...valid, ui: "ui.js" })).toMatchObject({ refused: "ui" });
  expect(parseManifest({ ...valid, title: "A\nB" })).toMatchObject({ refused: "title" });
  expect(parseManifest({ ...valid, title: "x".repeat(41) })).toMatchObject({ refused: "title" });
  expect(parseManifest({ ...valid, name: "Notes!" })).toMatchObject({ refused: "name" });
});

test("the core range takes in this Core's version", () => {
  for (const core of ["2", "^2.0.0", ">=2.0.0 <3.0.0", "2.x"])
    expect(parseManifest({ ...valid, core })).toEqual({ ...valid, core });
});

test("an operation named twice is granted once", () => {
  const twice = ["sh.unset.plugin.profile.read", "sh.unset.plugin.profile.read"] as const;
  expect(parseManifest({ ...valid, operations: twice })).toEqual(valid);
});

test("a refusal says what the field must be", () => {
  expect(parseManifest({ ...valid, version: "^1.2.3" })).toEqual({
    refused: "version",
    why: "An exact version, MAJOR.MINOR.PATCH, such as 1.0.0.",
  });
  const unknown = parseManifest({ ...valid, operations: ["sh.unset.plugin.calendar.read"] });
  expect(unknown).toMatchObject({ refused: "operations" });
  expect((unknown as { why: string }).why).toStartWith("Core offers no operation sh.unset.plugin.calendar.read.");
  const untitled = parseManifest({ ...valid, title: undefined });
  expect(untitled).toMatchObject({ refused: "title" });
  expect((untitled as { why: string }).why).not.toBe("");
});

test("fields Core does not read are ignored, and named for the developer", () => {
  const typo = { ...valid, operation: ["sh.unset.plugin.notify"], icon: "icon.svg" };
  expect(parseManifest(typo)).toEqual(valid);
  expect(ignoredFields(typo)).toEqual(["operation", "icon"]);
  expect(ignoredFields(valid)).toEqual([]);
});
