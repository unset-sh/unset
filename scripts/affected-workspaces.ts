// Which workspaces a change rechecks, and whether the final `ci` job should fail.
// Dependency edges are read from each workspace package.json (`workspace:` specs); PATH_READERS adds only the reads
// by file path that no package.json records.
// A push, or a change to the root install and the shared lint setup, rechecks every workspace.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_PATH, loadCiWorkspaces, matrixRows } from "./ci-workspaces.ts";

export type Workspace = {
  /** Folder name, which is also the CI job id: `api`, `authz`. */
  id: string;
  /** Path from the repository root, such as `apps/api`. */
  dir: string;
  name: string;
  /** Package names of dependencies whose spec starts with `workspace:`. */
  dependsOn: string[];
};

export type JobReport = {
  name: string;
  result: string;
  /** Present for a workspace job. `"true"` when `changes` selected it. */
  affected?: string;
};

const ROOT_FILES = new Set(["package.json", "bun.lock", "bunfig.toml", ".bun-version"]);
/** Scripts every workspace job runs: a change to one reruns them all. */
const SHARED_JOB_SCRIPTS = new Set(["scripts/coverage-floor.ts", "scripts/ci-workspaces.ts"]);
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
const ALWAYS_JOBS = ["changes", "root", "scan", "traefik"] as const;
/** The matrix job that runs every affected workspace's entry in .github/ci-workspaces.json. */
const WORKSPACES_JOB = "workspaces";
/** Runs deploy/test against the built API and image worker: in a pull request that changes either, or deploy/. */
const STACK_JOB = "stack-tests";
/** Runs web and the API together in a browser: in a pull request that changes either, or a service they run on. */
const JOURNEYS_JOB = "web-and-api";
/** Paths that workspaces read by file path, which no package.json records: a change there also rechecks these. */
const PATH_READERS: Record<string, string[]> = {
  // The publish builds of the three published packages end in this script.
  "scripts/stage-package.ts": ["lexicons", "plugin-contract", "plugin-sdk"],
  // The API's runner integration test starts the runner.
  "apps/plugin-runner": ["api"],
  // chat brings its chat-synapse row, the Synapse black-box tests: the real door, the policy image, the API's
  // chat-server code and the envelope that signs its tickets, and the compose files and Traefik routes that start and
  // expose Synapse.
  "apps/chat-door": ["chat"],
  "apps/chat-server-policy": ["chat"],
  "apps/api/src/libs/chat-server": ["chat"],
  "apps/api/src/libs/media-bucket": ["chat"],
  "apps/api/src/domains/chat": ["chat"],
  "apps/api/src/shared/identity": ["chat"],
  "packages/chat-envelope": ["chat"],
  deploy: ["chat"],
  "compose.yaml": ["chat"],
};

type JsonRecord = Record<string, unknown>;

export function normalizePath(file: string): string {
  let path = file.trim().replaceAll("\\", "/");
  if (path.startsWith("./")) path = path.slice(2);
  while (path.endsWith("/") && path.length > 1) path = path.slice(0, -1);
  return path;
}

/** Root install, TypeScript, lint and workflow files: every workspace has to run. */
export function marksEveryWorkspace(file: string): boolean {
  const path = normalizePath(file);
  if (
    ROOT_FILES.has(path) ||
    SHARED_JOB_SCRIPTS.has(path) ||
    path === CONFIG_PATH ||
    path.startsWith(".github/workflows/")
  )
    return true;
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.startsWith("tsconfig") || isEslintConfig(base) || isDependencyCruiserConfig(base);
}

function isEslintConfig(base: string): boolean {
  return base.startsWith("eslint.config.") || base.startsWith(".eslintrc");
}

function isDependencyCruiserConfig(base: string): boolean {
  return base.startsWith(".dependency-cruiser.") || base.startsWith("dependency-cruiser.config.");
}

export function loadWorkspaces(root: string): Workspace[] {
  const manifest = readJson(join(root, "package.json"));
  const patterns = workspacePatterns(manifest);
  const dirs = patterns.flatMap((pattern) => expandPattern(root, pattern)).sort();
  const workspaces: Workspace[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    const pkg = readJson(join(root, dir, "package.json"));
    const name = packageName(pkg, dir);
    const id = dir.slice(dir.lastIndexOf("/") + 1);
    if (seen.has(id)) throw new Error(`Two workspaces share the folder name ${id}`);
    seen.add(id);
    workspaces.push({ id, dir, name, dependsOn: workspaceDependencies(pkg, dir) });
  }
  if (workspaces.length === 0) throw new Error(`${root} has no workspaces`);
  return workspaces;
}

/**
 * Workspaces a change rechecks: the folders of the changed files, plus every workspace that depends on one of
 * those or reads its folder by file path, directly or further out. `all` is a push to `staging` or `main`.
 */
export function affectedIds(files: readonly string[], workspaces: readonly Workspace[], all = false): Set<string> {
  const dependents = dependentsById(workspaces);
  if (all || files.some((file) => marksEveryWorkspace(file))) {
    return new Set(workspaces.map((workspace) => workspace.id));
  }
  const affected = new Set<string>();
  // Workspaces whose own files, or a workspace they depend on, changed: only their readers recheck too.
  const changed = new Set<string>();
  const queue: { id: string; code: boolean }[] = [];
  const select = (id: string, code: boolean): void => {
    if (code ? changed.has(id) : affected.has(id)) return;
    affected.add(id);
    if (code) changed.add(id);
    queue.push({ id, code });
  };
  for (const file of files) {
    const path = normalizePath(file);
    const owner = workspaceFor(path, workspaces);
    if (owner !== undefined) select(owner, true);
    for (const id of readersOf(path)) select(id, false);
  }
  const dirs = new Map(workspaces.map((workspace) => [workspace.id, workspace.dir]));
  let next = queue.shift();
  while (next !== undefined) {
    const after = dependents.get(next.id);
    const dir = dirs.get(next.id);
    if (after === undefined || dir === undefined) throw new Error(`No dependent list for ${next.id}`);
    for (const id of after) select(id, true);
    if (next.code) for (const id of readersOf(dir)) select(id, false);
    next = queue.shift();
  }
  return affected;
}

/** Whether a change reaches what the Docker stack tests start: an image they build, or a file under deploy/. */
export function affectsStack(files: readonly string[], affected: ReadonlySet<string>): boolean {
  return (
    affected.has("api") || affected.has("image-worker") || files.some((file) => within(normalizePath(file), "deploy"))
  );
}

/** Whether a change reaches what the browser journeys start: web, the API, or the services' images and settings. */
export function affectsJourneys(files: readonly string[], affected: ReadonlySet<string>): boolean {
  const services = ["compose.yaml", "deploy/services", "deploy/environments/staging/picture-hash-list.txt"];
  return (
    affected.has("web") ||
    affected.has("api") ||
    files.some((file) => services.some((path) => within(normalizePath(file), path)))
  );
}

/** `$GITHUB_OUTPUT` lines: the affected workspaces' matrix rows as JSON, and whether there are any. */
export function matrixOutput(root: string, affected: ReadonlySet<string>): string {
  const names = new Map(loadWorkspaces(root).map((workspace) => [workspace.id, workspace.name]));
  const rows = matrixRows(loadCiWorkspaces(root), affected, names);
  return `matrix=${JSON.stringify(rows)}\nany=${rows.length > 0 ? "true" : "false"}\n`;
}

/**
 * The final job fails unless every always-on job succeeded, and each workspace job either succeeded or was
 * skipped because it was not affected. Any other result, including `cancelled`, fails.
 */
export function gateError(jobs: readonly JobReport[]): string | undefined {
  const problems: string[] = [];
  for (const job of jobs) {
    if (job.affected === undefined) {
      if (job.result !== "success") problems.push(`${job.name} ${job.result}`);
      continue;
    }
    if (job.result === "success") continue;
    if (job.result === "skipped" && job.affected !== "true") continue;
    problems.push(`${job.name} ${job.result} (affected=${job.affected})`);
  }
  return problems.length === 0 ? undefined : problems.join("\n");
}

/**
 * Job results the workflow passes in the environment: `CHANGES`, `ROOT`, `SCAN`, `TRAEFIK`, `WORKSPACES` and
 * `WORKSPACES_AFFECTED`, `STACK` and `STACK_AFFECTED`, `JOURNEYS` and `JOURNEYS_AFFECTED`.
 */
export function reportsFromEnv(env: Readonly<Record<string, string | undefined>>): JobReport[] {
  const reports: JobReport[] = ALWAYS_JOBS.map((name) => ({ name, result: env[name.toUpperCase()] ?? "" }));
  const key = WORKSPACES_JOB.toUpperCase();
  reports.push({ name: WORKSPACES_JOB, result: env[key] ?? "", affected: env[`${key}_AFFECTED`] ?? "" });
  reports.push({ name: STACK_JOB, result: env["STACK"] ?? "", affected: env["STACK_AFFECTED"] ?? "" });
  reports.push({ name: JOURNEYS_JOB, result: env["JOURNEYS"] ?? "", affected: env["JOURNEYS_AFFECTED"] ?? "" });
  return reports;
}

function dependentsById(workspaces: readonly Workspace[]): Map<string, string[]> {
  const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace.id]));
  const dependents = new Map<string, string[]>(workspaces.map((workspace) => [workspace.id, []]));
  for (const workspace of workspaces) {
    for (const name of workspace.dependsOn) {
      const dependency = byName.get(name);
      if (dependency === undefined) {
        throw new Error(`${workspace.dir} depends on ${name}, which is not a workspace in this repository`);
      }
      const list = dependents.get(dependency);
      if (list === undefined) throw new Error(`${dependency} is not a workspace`);
      list.push(workspace.id);
    }
  }
  return dependents;
}

const within = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`);

function readersOf(path: string): string[] {
  return Object.entries(PATH_READERS).flatMap(([dir, ids]) => (within(path, dir) ? ids : []));
}

function workspaceFor(path: string, workspaces: readonly Workspace[]): string | undefined {
  let found: Workspace | undefined;
  for (const workspace of workspaces) {
    if (within(path, workspace.dir)) {
      if (found === undefined || workspace.dir.length > found.dir.length) found = workspace;
    }
  }
  return found?.id;
}

function workspacePatterns(manifest: JsonRecord): string[] {
  const field = manifest.workspaces;
  if (Array.isArray(field) && field.every((pattern) => typeof pattern === "string")) return field;
  if (
    isRecord(field) &&
    Array.isArray(field.packages) &&
    field.packages.every((pattern) => typeof pattern === "string")
  ) {
    return field.packages;
  }
  throw new Error("package.json workspaces.packages is missing");
}

function expandPattern(root: string, pattern: string): string[] {
  if (!pattern.endsWith("/*") || pattern.slice(0, -2).includes("*")) {
    throw new Error(`Unsupported workspaces pattern ${pattern}; expected one directory, such as apps/*`);
  }
  const base = pattern.slice(0, -2);
  const directory = join(root, base);
  if (!existsSync(directory)) throw new Error(`Workspaces pattern ${pattern} does not match a directory`);
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = `${base}/${entry.name}`;
    if (existsSync(join(root, dir, "package.json"))) found.push(dir);
  }
  return found;
}

function workspaceDependencies(pkg: JsonRecord, dir: string): string[] {
  const names = new Set<string>();
  for (const field of DEPENDENCY_FIELDS) {
    const value = pkg[field];
    if (value === undefined) continue;
    if (!isRecord(value)) throw new Error(`${dir}/package.json ${field} is not an object`);
    for (const [name, spec] of Object.entries(value)) {
      if (typeof spec !== "string") throw new Error(`${dir}/package.json ${field}.${name} is not a string`);
      if (spec.startsWith("workspace:")) names.add(name);
    }
  }
  return [...names].sort();
}

function packageName(pkg: JsonRecord, dir: string): string {
  if (typeof pkg.name !== "string" || pkg.name === "") throw new Error(`${dir}/package.json has no name`);
  return pkg.name;
}

function readJson(path: string): JsonRecord {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(parsed)) throw new Error(`${path} is not a JSON object`);
  return parsed;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function changedFiles(): string[] {
  if (process.stdin.isTTY === true) {
    throw new Error("Pass changed paths on stdin, one per line, or pass --all.");
  }
  return readFileSync(0, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function main(): void {
  const flag = process.argv[2];
  if (process.argv.length > 3 || (flag !== undefined && flag !== "--all" && flag !== "--gate")) {
    throw new Error("Usage: bun scripts/affected-workspaces.ts [--all | --gate]");
  }
  if (flag === "--gate") {
    const error = gateError(reportsFromEnv(process.env));
    if (error !== undefined) {
      process.stderr.write(`${error}\n`);
      process.exitCode = 1;
    }
    return;
  }
  const workspaces = loadWorkspaces(process.cwd());
  const files = flag === "--all" ? [] : changedFiles();
  const affected = affectedIds(files, workspaces, flag === "--all");
  // Only a pull request: a staging push has jobs of its own, and the merge queue and main run no Docker stack.
  const pullRequest = process.env["EVENT_NAME"] === "pull_request";
  const stack = pullRequest && affectsStack(files, affected);
  const journeys = pullRequest && affectsJourneys(files, affected);
  process.stdout.write(`${matrixOutput(process.cwd(), affected)}stack=${stack}\njourneys=${journeys}\n`);
}

if (import.meta.main) main();
