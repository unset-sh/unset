// Generated output has one producer, its workspace's `generate` script, and Bun orders the scripts by package.json
// dependencies. Bun 1.4.5 (src/runtime/cli/filter_run.rs) links only direct dependencies between packages that have the
// script, and drops all ordering if they form a cycle.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadWorkspaces, type Workspace } from "./affected-workspaces.ts";

const ROOT = join(import.meta.dirname, "..");
const workspaces = loadWorkspaces(ROOT);
const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace]));

const scripts = (dir: string): Record<string, string> =>
  (JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ??
  {};
const generates = (workspace: Workspace): boolean => scripts(workspace.dir).generate !== undefined;

/** Every workspace dependency of `start`, following only those `through` accepts. */
function reach(start: Workspace, through: (workspace: Workspace) => boolean): Set<string> {
  const found = new Set<string>();
  const queue = [start];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const name of next.dependsOn) {
      const dependency = byName.get(name);
      if (dependency === undefined || found.has(name) || !through(dependency)) continue;
      found.add(name);
      queue.push(dependency);
    }
  }
  return found;
}

describe("the generate graph", () => {
  test("has these producers", () => {
    expect(
      workspaces
        .filter(generates)
        .map((workspace) => workspace.id)
        .sort(),
    ).toEqual(["api", "brand", "lexicons", "rendering", "ui", "web"]);
  });

  test.each(workspaces.filter(generates).map((workspace) => [workspace.id, workspace] as const))(
    "orders %s after every producer it depends on, with no cycle",
    (_id, workspace) => {
      const all = [...reach(workspace, () => true)].filter((name) => generates(byName.get(name) as Workspace));
      const ordered = reach(workspace, generates);
      expect(all.filter((name) => !ordered.has(name))).toEqual([]);
      expect(ordered.has(workspace.name)).toBe(false);
    },
  );

  test("is what the root generate script runs", () => {
    expect(scripts(".").generate).toBe("bun run --filter '*' generate");
  });
});

test.each(["plugin-contract", "plugin-sdk"])("%s's publish build leaves its dependencies' builds to Bun", (id) => {
  const { build, "pack:check": packCheck } = scripts(`packages/${id}`);
  expect(build).not.toContain("--filter");
  expect(packCheck).toStartWith(`bun run --filter '@unset-sh/${id}...' build && `);
});
