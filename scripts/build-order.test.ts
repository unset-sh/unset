// Generated output has one producer, its workspace's `generate` script, and Bun orders the scripts by package.json
// dependencies. Bun 1.5.0 (src/runtime/cli/filter_run.rs) links only direct dependencies between packages that have the
// script, and drops all ordering if they form a cycle.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

/** A workspace of two packages: the consumer sorts first, and reads what its dependency's `generate` writes late. */
function fixture(rootScripts: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "build-order-"));
  const write = (path: string, content: unknown) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), typeof content === "string" ? content : JSON.stringify(content));
  };
  write("package.json", { name: "root", private: true, workspaces: ["packages/*"], scripts: rootScripts });
  write("packages/producer/package.json", {
    name: "@fixture/producer",
    exports: "./gen.ts",
    scripts: { generate: "sleep 0.5 && echo 'export const word = \"made\";' > gen.ts", compile: "true" },
  });
  write("packages/consumer/package.json", {
    name: "@fixture/consumer",
    dependencies: { "@fixture/producer": "workspace:*" },
    // Its own generated file imports the producer's, so it cannot be written first.
    scripts: {
      generate: "bun -e 'await import(\"@fixture/producer\")' && cp index.in.ts index.ts",
      compile: "bun build index.ts --outdir dist",
    },
  });
  write("packages/consumer/index.in.ts", 'import { word } from "@fixture/producer";\nconsole.log(word);\n');
  return dir;
}

test("the root generate and build scripts compile a consumer from a clean checkout", () => {
  const root = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> })
    .scripts;
  const dir = fixture({ generate: root.generate ?? "", build: root.build ?? "" });
  try {
    for (const args of [["install"], ["run", "generate"], ["run", "build"]]) {
      const ran = Bun.spawnSync([process.execPath, ...args], {
        cwd: dir,
        env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env["PATH"] ?? ""}` },
      });
      expect(ran.exitCode, `bun ${args.join(" ")}: ${ran.stderr.toString()}${ran.stdout.toString()}`).toBe(0);
    }
    const built = Bun.spawnSync([process.execPath, join(dir, "packages/consumer/dist/index.js")]);
    expect(built.stdout.toString()).toBe("made\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
