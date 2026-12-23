// One version per library: a dependency that two manifests share, or that a catalog lists, takes it from the root
// package.json's catalogs, so the workspaces cannot drift apart.
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

type Manifest = Partial<Record<(typeof SECTIONS)[number], Record<string, string>>> & {
  readonly workspaces?: {
    readonly catalog?: Record<string, string>;
    readonly catalogs?: Record<string, Record<string, string>>;
  };
};

const read = (path: string): Manifest => JSON.parse(readFileSync(join(ROOT, path), "utf8")) as Manifest;
const root = read("package.json");
const manifests = [
  "package.json",
  ...["apps", "packages"].flatMap((folder) =>
    readdirSync(join(ROOT, folder))
      .map((name) => `${folder}/${name}/package.json`)
      .filter((path) => existsSync(join(ROOT, path))),
  ),
];
const catalogued = new Set([
  ...Object.keys(root.workspaces?.catalog ?? {}),
  ...Object.values(root.workspaces?.catalogs ?? {}).flatMap((catalog) => Object.keys(catalog)),
]);

const uses = manifests.flatMap((path) =>
  SECTIONS.flatMap((section) =>
    Object.entries(read(path)[section] ?? {})
      .filter(([, version]) => !version.startsWith("workspace:"))
      .map(([name, version]) => ({ path, name, version })),
  ),
);

test("finds the workspaces' dependencies", () => {
  expect(manifests.length).toBeGreaterThan(20);
  expect(uses.length).toBeGreaterThan(100);
});

type Use = (typeof uses)[number];
const shown = ({ path, name, version }: Use) => `${path} ${name}@${version}`;

/** Dependencies two manifests share, or a catalog lists, that name a version of their own. */
function unpinned(all: readonly Use[]): string[] {
  const holders = new Map<string, Set<string>>();
  for (const { path, name } of all) holders.set(name, (holders.get(name) ?? new Set()).add(path));
  return all
    .filter(({ name }) => catalogued.has(name) || (holders.get(name)?.size ?? 0) > 1)
    .filter(({ version }) => !version.startsWith("catalog:"))
    .map(shown);
}

/** Dependencies that name a catalog the root does not have. */
function unknownCatalogs(all: readonly Use[]): string[] {
  const named = new Set(Object.keys(root.workspaces?.catalogs ?? {}));
  return all
    .filter(({ version }) => version.startsWith("catalog:") && version !== "catalog:")
    .filter(({ version }) => !named.has(version.slice("catalog:".length)))
    .map(shown);
}

test("pins every shared or catalogued dependency through a catalog", () => {
  expect(unpinned(uses)).toEqual([]);
});

test("names only catalogs that exist", () => {
  expect(unknownCatalogs(uses)).toEqual([]);
});

test("a version written twice, or a catalog nobody defined, is found", () => {
  const planted = [
    { path: "apps/a/package.json", name: "planted", version: "1.0.0" },
    { path: "apps/b/package.json", name: "planted", version: "catalog:planted" },
    { path: "apps/a/package.json", name: "alone", version: "1.0.0" },
  ];
  expect(unpinned(planted)).toEqual(["apps/a/package.json planted@1.0.0"]);
  expect(unknownCatalogs(planted)).toEqual(["apps/b/package.json planted@catalog:planted"]);
});
