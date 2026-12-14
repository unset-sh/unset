import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FLOORS, floorError, lineTotals } from "./coverage-floor.ts";
import { loadWorkspaces } from "./affected-workspaces.ts";

const repo = join(import.meta.dirname, "..");

const record = (source: string, found: number, hit: number): string =>
  `TN:\nSF:${source}\nLF:${found}\nLH:${hit}\nend_of_record\n`;

function lcovFile(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "lcov-")), "lcov.info");
  writeFileSync(path, text);
  return path;
}

async function floor(id: string, lcov: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "scripts/coverage-floor.ts", id, lcov], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, stdout, stderr };
}

describe("coverage floor", () => {
  test("counts the workspace's own files, whether the tests ran in the workspace or at the root", () => {
    const inWorkspace = record("package.json", 10, 9) + record("../../packages/seal/package.json", 100, 0);
    expect(lineTotals(inWorkspace, repo, "apps/api")).toEqual({ found: 10, hit: 9 });
    const atRoot = record("packages/seal/package.json", 4, 2) + record("packages/server-kit/package.json", 100, 0);
    expect(lineTotals(atRoot, repo, "packages/seal")).toEqual({ found: 4, hit: 2 });
  });

  test("fails below the floor and on an lcov with none of the workspace's lines", () => {
    expect(floorError("api", { found: 100, hit: 89 }, 90)).toContain("89.00% is below its floor of 90%");
    expect(floorError("api", { found: 100, hit: 90 }, 90)).toBeUndefined();
    expect(floorError("api", { found: 0, hit: 0 }, 90)).toContain("none of its own lines");
    expect(() => lineTotals(record("package.json", -1, 0), repo, "apps/api")).toThrow("not a count");
  });

  test("exits 1 below api's floor and 0 above it", async () => {
    const below = await floor("api", lcovFile(record("package.json", 100, 80)));
    expect(below.code).toBe(1);
    expect(below.stderr).toContain("below its floor");
    const above = await floor("api", lcovFile(record("package.json", 100, 95)));
    expect(above.code).toBe(0);
    expect(above.stdout).toContain("95.00%");
  });

  test("names only workspaces that exist", () => {
    const ids = new Set(loadWorkspaces(repo).map((workspace) => workspace.id));
    for (const id of Object.keys(FLOORS)) expect(ids.has(id)).toBe(true);
  });
});
