// Generated output has one producer, its workspace's `generate` script, and Bun orders the scripts by package.json
// dependencies. Bun 1.5.0 (src/runtime/cli/filter_run.rs) links only direct dependencies between packages that have the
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
const has =
  (script: string) =>
  (workspace: Workspace): boolean =>
    scripts(workspace.dir)[script] !== undefined;
const ids = (script: string) =>
  workspaces
    .filter(has(script))
    .map((workspace) => workspace.id)
    .sort();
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

const PRODUCERS = ["generate", "compile"] as const;

describe.each(PRODUCERS)("the %s graph", (script) => {
  test.each(workspaces.filter(has(script)).map((workspace) => [workspace.id, workspace] as const))(
    "orders %s after every producer it depends on, with no cycle",
    (_id, workspace) => {
      // Web takes only types from the API, so its build reads nothing the API's dependencies compile.
      const reads = (dependency: Workspace) => !(script === "compile" && dependency.id === "api");
      const all = [...reach(workspace, reads)].filter((name) => has(script)(byName.get(name) as Workspace));
      const ordered = reach(workspace, has(script));
      expect(all.filter((name) => !ordered.has(name))).toEqual([]);
      expect(ordered.has(workspace.name)).toBe(false);
    },
  );
});

describe("the root scripts", () => {
  test("generate runs every generate script", () => {
    expect(ids("generate")).toEqual(["api", "brand", "lexicons", "rendering", "ui", "web"]);
    expect(scripts(".").generate).toBe("bun run --filter '*' generate");
  });

  test("build runs one compile script for every workspace that builds", () => {
    expect(ids("compile")).toEqual(ids("build"));
    expect(scripts(".").build).toBe("bun run --filter '*' compile");
  });

  test("check runs web's alone, since it generates what others are reading", () => {
    expect(scripts(".").check).toContain(
      "bun run --filter '*' --filter '!@unset-sh/web' check && bun run --filter @unset-sh/web check &&",
    );
  });
});

test.each(["lexicons", "plugin-contract", "plugin-sdk"])("%s's build compiles its dependencies first", (id) => {
  const { build, compile, "pack:check": packCheck } = scripts(`packages/${id}`);
  expect(build).toBe(`bun run --filter '@unset-sh/${id}...' compile`);
  expect(compile).not.toContain("--filter");
  expect(packCheck).toStartWith("bun run build && ");
});

test.each(["check", "typecheck", "test", "test:bun"])("web's %s prepares a clean checkout itself", (name) => {
  const web = scripts("apps/web");
  expect(web.prerequisites).toBe("bun run --filter '@unset-sh/web...' generate");
  expect(web[name]).toStartWith("bun run prerequisites && ");
  expect(web[`${name}:prepared`]).not.toContain("prerequisites");
});

test("CI generates once for web, then runs its prepared scripts", () => {
  const config = JSON.parse(readFileSync(join(ROOT, ".github/ci-workspaces.json"), "utf8")) as {
    workspaces: { web: { command: string } };
  };
  expect(config.workspaces.web.command).toBe(
    ["check", "test", "test:bun"].map((name) => `bun run --filter @unset-sh/web ${name}:prepared`).join(" && "),
  );
});
