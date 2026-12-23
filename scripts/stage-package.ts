// Completes a built package for publishing (docs/plugins.md): writes dist/package.json from the package's own, with
// the exports its publishConfig names, and copies LICENSE and README.md beside it. Run from the package folder after
// tsc. `bun publish` then runs in dist/, so the workspace keeps exporting sources (Bun 1.5.0's pack ignores
// publishConfig's exports and runs no prepack under bunfig's ignoreScripts). dist/ is outside the workspace, so
// `bun publish` cannot rewrite workspace:* there: this does, to the sibling's version, as it would.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

import { Glob } from "bun";

type Manifest = Record<string, unknown> & { publishConfig?: Record<string, unknown> };

const OMITTED = ["private", "scripts", "devDependencies", "files", "publishConfig", "exports", "bin"];

type Versions = ReadonlyMap<string, string>;

function pinned(dependencies: unknown, versions: Versions): unknown {
  if (typeof dependencies !== "object" || dependencies === null) return dependencies;
  return Object.fromEntries(
    Object.entries(dependencies).map(([name, range]) => {
      if (range !== "workspace:*") return [name, range];
      const version = versions.get(name);
      if (version === undefined) throw new Error(`${name} is not a workspace package`);
      return [name, version];
    }),
  );
}

export function stagedManifest(manifest: Manifest, versions: Versions = new Map()): Manifest {
  const { publishConfig, ...rest } = manifest;
  if (publishConfig?.exports === undefined) throw new Error("package.json has no publishConfig.exports");
  const { exports, bin, ...registry } = publishConfig;
  const kept = Object.fromEntries(Object.entries(rest).filter(([key]) => !OMITTED.includes(key)));
  const staged = { ...kept, ...(bin === undefined ? {} : { bin }), exports, publishConfig: registry };
  return "dependencies" in staged ? { ...staged, dependencies: pinned(staged.dependencies, versions) } : staged;
}

if (import.meta.main) {
  const manifest = JSON.parse(readFileSync("package.json", "utf8")) as Manifest;
  const versions = new Map<string, string>();
  for (const path of new Glob("../*/package.json").scanSync()) {
    const sibling = JSON.parse(readFileSync(path, "utf8")) as { name?: string; version?: string };
    if (sibling.name !== undefined && sibling.version !== undefined) versions.set(sibling.name, sibling.version);
  }
  writeFileSync("dist/package.json", `${JSON.stringify(stagedManifest(manifest, versions), null, 2)}\n`);
  for (const file of ["LICENSE", "README.md"]) if (existsSync(file)) copyFileSync(file, `dist/${file}`);
}
