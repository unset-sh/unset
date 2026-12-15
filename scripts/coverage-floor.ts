// Fails when a workspace's line coverage is below its floor in .github/ci-workspaces.json. Totals lines found (LF) and hit (LH) over the workspace's
// own source files in its coverage/lcov.info, so one weak file does not fail the run the way Bun's coverageThreshold
// does, and code from another workspace that its tests happen to load does not count.

import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { loadWorkspaces } from "./affected-workspaces.ts";
import { coverageFloor, loadCiWorkspaces } from "./ci-workspaces.ts";

export type LineTotals = { found: number; hit: number };

/**
 * Lines found and hit in the files under `dir`. An lcov `SF:` path is relative to the folder the tests ran in: the
 * workspace for `bun run --filter`, the repository root for `bun test packages/<name>`.
 */
export function lineTotals(lcov: string, root: string, dir: string): LineTotals {
  const own = resolve(root, dir);
  let counted = false;
  let found = 0;
  let hit = 0;
  for (const line of lcov.split("\n")) {
    if (line.startsWith("SF:")) {
      const source = line.slice(3).trim();
      counted = [resolve(own, source), resolve(root, source)].some((path) => {
        const inside = relative(own, path);
        return !inside.startsWith("..") && existsSync(path);
      });
    } else if (counted && line.startsWith("LF:")) found += count(line);
    else if (counted && line.startsWith("LH:")) hit += count(line);
  }
  return { found, hit };
}

function count(line: string): number {
  const value = Number(line.slice(3));
  if (!Number.isInteger(value) || value < 0) throw new Error(`lcov line ${line} is not a count`);
  return value;
}

export const percent = ({ found, hit }: LineTotals): number => (hit / found) * 100;

export function floorError(id: string, totals: LineTotals, floor: number): string | undefined {
  if (totals.found === 0) return `${id}: its lcov lists none of its own lines`;
  const value = percent(totals);
  return value < floor ? `${id}: line coverage ${value.toFixed(2)}% is below its floor of ${floor}%` : undefined;
}

function main(): void {
  const [id, path] = process.argv.slice(2);
  if (id === undefined || process.argv.length > 4) {
    throw new Error("Usage: bun scripts/coverage-floor.ts <workspace> [lcov.info]");
  }
  const root = process.cwd();
  const workspace = loadWorkspaces(root).find((candidate) => candidate.id === id);
  if (workspace === undefined) throw new Error(`${id} is not a workspace`);
  const floor = coverageFloor(loadCiWorkspaces(root), id);
  const lcov = path ?? join(workspace.dir, "coverage", "lcov.info");
  if (!existsSync(lcov)) throw new Error(`${lcov} does not exist; run the tests with --coverage first`);
  const totals = lineTotals(readFileSync(lcov, "utf8"), root, workspace.dir);
  const error = floorError(id, totals, floor);
  if (error !== undefined) {
    process.stderr.write(`${error}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `${id}: ${totals.hit} of ${totals.found} lines, ${percent(totals).toFixed(2)}% (floor ${floor}%)\n`,
  );
}

if (import.meta.main) main();
