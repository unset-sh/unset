import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const AGENT_FOLDERS = [".agents/", ".claude/", ".codex/", ".cursor/"];

const tracked = Bun.spawnSync(["git", "ls-files", "*AGENTS.md", "*CLAUDE.md", "AGENTS.md", "CLAUDE.md"], { cwd: ROOT })
  .stdout.toString()
  .split("\n")
  .filter((path) => path !== "" && !AGENT_FOLDERS.some((folder) => path.startsWith(folder)));
const named = (name: string) => tracked.filter((path) => path === name || path.endsWith(`/${name}`));
const lines = (path: string) => readFileSync(join(ROOT, path), "utf8").trimEnd().split("\n").length;

test("finds the instruction files", () => {
  expect(named("AGENTS.md")).toContain("AGENTS.md");
});

test("the root AGENTS.md is at most 100 lines", () => {
  expect(lines("AGENTS.md")).toBeLessThanOrEqual(100);
});

test("a folder AGENTS.md is at most 60 lines", () => {
  const over = (limit: number) =>
    named("AGENTS.md")
      .filter((path) => path !== "AGENTS.md" && lines(path) > limit)
      .map((path) => `${path}: ${lines(path)}`);
  expect(over(60)).toEqual([]);
  // A limit no file can meet finds a known one.
  expect(over(0)).toContain(`apps/api/AGENTS.md: ${lines("apps/api/AGENTS.md")}`);
});

test("every CLAUDE.md sits beside an AGENTS.md", () => {
  const folders = new Set(named("AGENTS.md").map(dirname));
  const alone = (paths: readonly string[]) => paths.filter((path) => !folders.has(dirname(path)));
  expect(alone(named("CLAUDE.md"))).toEqual([]);
  expect(alone(["planted/CLAUDE.md", "apps/api/CLAUDE.md"])).toEqual(["planted/CLAUDE.md"]);
});
