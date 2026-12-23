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
  settings: [],
};

test("a manifest names an exact version, its author, the Core it runs on, known operations and its files", () => {
  expect(parseManifest(valid)).toEqual(valid);
  expect(parseManifest({ ...valid, $type: undefined })).toMatchObject({ refused: "$type" });
  expect(parseManifest({ ...valid, version: "^1.2.3" })).toMatchObject({ refused: "version" });
  expect(parseManifest({ ...valid, author: "alice" })).toMatchObject({ refused: "author" });
  // Neither fits the record key its stored values are kept under.
  for (const author of ["did:web:localhost%3A3000", `did:web:${"a".repeat(441)}`])
    expect(parseManifest({ ...valid, author })).toMatchObject({ refused: "author" });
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

test("an operation named twice is refused, and the refusal says where", () => {
  const twice = ["sh.unset.plugin.profile.read", "sh.unset.plugin.notify", "sh.unset.plugin.profile.read"];
  expect(parseManifest({ ...valid, operations: twice })).toEqual({
    refused: "operations[2]",
    why: "sh.unset.plugin.profile.read is already named: each operation once.",
  });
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

test("a field Core does not read is refused by name", () => {
  expect(parseManifest({ ...valid, operation: ["sh.unset.plugin.notify"] })).toEqual({
    refused: "operation",
    why: 'Core 2.4.0 reads no manifest field "operation".',
  });
});

test("settings are toggles, text and choices with unique keys, and the manifest may leave them out", () => {
  const { settings: _, ...none } = valid;
  expect(parseManifest(none)).toEqual(valid);
  const settings = [
    { key: "digest", label: "Daily digest", kind: "toggle" },
    { key: "greeting", label: "Greeting", description: "Shown first.", kind: "text", maxLength: 40 },
    { key: "tone", label: "Tone", kind: "choice", choices: ["Warm", "Plain"] },
    { key: "motto", label: "Motto", kind: "text" },
  ];
  expect(parseManifest({ ...valid, settings })).toEqual({
    ...valid,
    settings: [...settings.slice(0, 3), { key: "motto", label: "Motto", kind: "text", maxLength: 200 }],
  } as Manifest);
  for (const bad of [
    [settings[0], settings[0]],
    [{ key: "Digest", label: "x", kind: "toggle" }],
    [{ key: "a", label: "x", kind: "slider" }],
    [{ key: "a", label: "x", kind: "choice", choices: ["one"] }],
    [{ key: "a", label: "x", kind: "choice", choices: ["one", "one"] }],
    [{ key: "a", label: "x", kind: "toggle", choices: ["a", "b"] }],
    [{ key: "a", label: "two\nlines", kind: "toggle" }],
  ])
    expect(JSON.stringify(parseManifest({ ...valid, settings: bad }))).toMatch(/"refused":"settings\[/);
});
