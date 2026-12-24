// The approved packages in the image (index.ts): the repository's own list and folders, which this holds together for
// the build, and copies of them changed one way at a time, which must not be offered.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APPROVED_PLUGINS, parseApprovals, readPluginBundle } from "./index.ts";

const list = () => parseApprovals(readFileSync(join(APPROVED_PLUGINS, "approved.json"), "utf8")) ?? [];
const scratch = mkdtempSync(join(tmpdir(), "unset-bundle-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(scratch, "plugins-"));
  for (const file of ["manifest.json", "backend.js", "ui.html"])
    cpSync(join(APPROVED_PLUGINS, "hello", file), join(root, "hello", file));
  cpSync(join(APPROVED_PLUGINS, "approved.json"), join(root, "approved.json"));
});

const offered = async (folder: string) => {
  const reported: string[] = [];
  const error = (code: string, fields?: { reason?: unknown }) =>
    void reported.push(`${code} ${String(fields?.reason)}`);
  const { catalog, packages } = readPluginBundle(folder, { error });
  return { entries: await catalog.list(), packages, reported };
};
const approve = (change: (entries: Record<string, unknown>[]) => unknown) => {
  const entries = JSON.parse(readFileSync(join(root, "approved.json"), "utf8")) as Record<string, unknown>[];
  writeFileSync(join(root, "approved.json"), JSON.stringify(change(entries) ?? entries));
};

test("every plugin in the repository is approved as it is there, one per name, and the image carries its files", async () => {
  const { entries, reported } = await offered(APPROVED_PLUGINS);
  expect(reported).toEqual([]);
  expect(entries.map((entry) => entry.package)).toEqual(list().map((approved) => approved.hash));
  const folders = readdirSync(APPROVED_PLUGINS, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  expect(list().map((approved) => approved.folder)).toEqual(folders.map((folder) => folder.name).toSorted());
  const dockerfile = readFileSync(join(APPROVED_PLUGINS, "../../apps/api/Dockerfile"), "utf8");
  const context = readFileSync(join(APPROVED_PLUGINS, "../../apps/api/Dockerfile.dockerignore"), "utf8").split("\n");
  for (const [i, { manifest }] of entries.entries())
    for (const file of ["manifest.json", manifest.backend, manifest.ui]) {
      const path = `packages/plugins/${list()[i]?.folder}/${file}`;
      expect(dockerfile).toContain(path);
      expect(context).toContain(`!${path}`);
    }
});

test("a package's id is the one the package store knows it by", () => {
  const publish = join(APPROVED_PLUGINS, "../../deploy/services/unset/plugin-store/publish.ts");
  const printed = Bun.spawnSync([process.execPath, publish, join(APPROVED_PLUGINS, "hello"), "--print"]);
  expect(printed.stdout.toString().trim()).toBe(list().find((approved) => approved.name === "hello")?.hash ?? "");
});

test("the files offered are the bytes that were hashed, though the folder changes afterwards", async () => {
  const before = readFileSync(join(root, "hello/backend.js"), "utf8");
  const { entries, packages } = await offered(root);
  appendFileSync(join(root, "hello/backend.js"), "\n// changed");
  expect(await packages.file(entries[0]?.backend ?? "")).toBe(before);
  expect(await packages.file("0".repeat(64))).toBeNull();
});

test.each<[string, string, () => void]>([
  ["a byte of the backend", "hash", () => appendFileSync(join(root, "hello/backend.js"), "\n")],
  ["a byte of the page", "hash", () => appendFileSync(join(root, "hello/ui.html"), "\n")],
  ["a byte of the manifest", "hash", () => appendFileSync(join(root, "hello/manifest.json"), "\n")],
  ["a missing file", "unreadable", () => rmSync(join(root, "hello/ui.html"))],
  [
    "a file that is no text",
    "not_text",
    () => writeFileSync(join(root, "hello/ui.html"), new Uint8Array([0xff, 0xfe])),
  ],
  ["a file past the limit", "too_large", () => writeFileSync(join(root, "hello/ui.html"), "a".repeat(1024 * 1024 + 1))],
  [
    "a hash that is not its own",
    "hash",
    () => approve(([hello]) => void ((hello as { hash: string }).hash = "0".repeat(64))),
  ],
  [
    "another author",
    "not_the_approved_one",
    () => approve(([hello]) => void ((hello as { author: string }).author = "did:web:someone.else")),
  ],
  [
    "another version",
    "not_the_approved_one",
    () => approve(([hello]) => void ((hello as { version: string }).version = "9.9.9")),
  ],
])("a package with %s is not offered, and that is reported", async (_name, reason, change) => {
  change();
  const { entries, reported } = await offered(root);
  expect(entries).toEqual([]);
  expect(reported).toEqual([`plugin.package_refused ${reason}`]);
});

test("a manifest that names a file outside its package is refused before the file is opened", async () => {
  writeFileSync(join(root, "secret.js"), "a secret");
  const path = join(root, "hello/manifest.json");
  writeFileSync(path, readFileSync(path, "utf8").replace('"backend.js"', '"../secret.js"'));
  const { entries, reported } = await offered(root);
  expect(entries).toEqual([]);
  expect(reported).toEqual(["plugin.package_refused manifest"]);
});

test("a plugin that is not on the list is not offered, whatever its folder holds", async () => {
  approve(() => []);
  const { entries, reported } = await offered(root);
  expect([entries, reported]).toEqual([[], []]);
});

test("a second plugin of a name already offered is refused, and the first stays", async () => {
  approve((entries) => [...entries, ...entries]);
  const { entries, reported } = await offered(root);
  expect(entries).toHaveLength(1);
  expect(reported).toEqual(["plugin.package_refused name_taken"]);
});

test.each<[string, () => void]>([
  ["missing", () => rmSync(join(root, "approved.json"))],
  ["not JSON", () => writeFileSync(join(root, "approved.json"), "[")],
  [
    "with a folder outside packages/plugins",
    () => approve(([hello]) => void ((hello as { folder: string }).folder = "../hello")),
  ],
])("a list that is %s offers nothing, and that is reported", async (_name, change) => {
  change();
  const { entries, reported } = await offered(root);
  expect(entries).toEqual([]);
  expect(reported).toEqual(["plugin.approved_list_unreadable undefined"]);
});

test("a plugin on the list stays approved when its files are wrong, and an unreadable list tells nothing", async () => {
  const approved = () => readPluginBundle(root, { error: () => {} }).catalog.approved();
  expect(await approved()).toEqual([
    {
      author: "did:web:unset.sh",
      name: "hello",
      operations: (await offered(root)).entries[0]?.manifest.operations ?? null,
    },
  ]);
  appendFileSync(join(root, "hello/backend.js"), "\n// changed");
  expect(await approved()).toMatchObject([{ name: "hello", operations: null }]);
  writeFileSync(join(root, "approved.json"), "{");
  expect(await approved()).toBeNull();
});
