// Re-checks .agents/installed-skills.json against the worktree and the generated MCP clients.
//
//   bun scripts/verify-agent-assets.ts
//
// Every files[] sha256 and byte length must match the file on disk. A recorded symlink's sha256 is the
// SHA-256 of its relative target text; that is how the manifest records the three OWASP references links.
// Every links[] target must match, stay relative, and resolve inside this repository. Every symlink in the
// Git index or the untracked, non-ignored worktree must appear in links[], except those three paths: they
// are shared dataset links, documented in .agents/README.md, and they stay in files[] where their targets
// and hashes are still checked. Specialist export hashes must match the central definition and the native
// copy. The command then runs `python3 .agents/tools/export-clients.py --check`.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep, win32 } from "node:path";

const MANIFEST = ".agents/installed-skills.json";
const EXPORT_CLIENTS = ".agents/tools/export-clients.py";
const SHA256 = /^[0-9a-f]{64}$/;
const GIT_BLOB = /^[0-9a-f]{40}$/;

/**
 * Upstream OWASP skill `references` symlinks. They are in files[] (with targets and hashes) and absent
 * from links[]. .agents/README.md, "OWASP resource paths", documents why they stay pointed at the shared
 * datasets. This list is the only symlink exception.
 */
export const OWASP_REFERENCE_LINK_PATHS = [
  ".agents/vendor/owasp/plugins/code-security-skills/skills/securability-engineering-review/references",
  ".agents/vendor/owasp/plugins/code-security-skills/skills/securability-engineering/references",
  ".agents/vendor/owasp/plugins/code-security-skills/skills/security-guidance/references",
] as const;

const OWASP_REFERENCE_LINKS = new Set<string>(OWASP_REFERENCE_LINK_PATHS);

export type RecordedFile = {
  path: string;
  type: "file";
  sha256: string;
  bytes: number;
  git_blob_sha?: string;
};

export type RecordedSymlink = {
  path: string;
  type: "symlink";
  sha256: string;
  target: string;
  git_blob_sha?: string;
};

export type RecordedEntry = RecordedFile | RecordedSymlink;

export type LinkRecord = {
  path: string;
  target: string;
};

export type AgentRecord = {
  name: string;
  claude_source_path: string;
  claude_path: string;
  claude_sha256: string;
  codex_source_path: string;
  codex_path: string;
  codex_sha256: string;
};

type LoadedManifest = {
  parsed: boolean;
  files: RecordedEntry[];
  links: LinkRecord[];
  agents: AgentRecord[];
  problems: string[];
};

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function gitBlobSha1(bytes: Buffer): string {
  return createHash("sha1")
    .update(`blob ${String(bytes.length)}\0`)
    .update(bytes)
    .digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function repoPath(path: string): boolean {
  if (path.length === 0 || path.startsWith("/") || win32.isAbsolute(path)) return false;
  if (path.includes("\\") || path.includes("\0")) return false;
  return path.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

function isInside(rootReal: string, candidate: string): boolean {
  const rel = relative(rootReal, candidate);
  if (rel === "") return true;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isRelativeTarget(target: string): boolean {
  return target.length > 0 && !target.startsWith("/") && !win32.isAbsolute(target) && !target.includes("\\");
}

function errorText(error: unknown): string {
  if (typeof error !== "object" || error === null) return "command failed";
  const stderr = "stderr" in error ? bufferText(error.stderr) : "";
  const stdout = "stdout" in error ? bufferText(error.stdout) : "";
  const detail = `${stderr}${stdout}`.trim();
  if (detail.length > 0) return detail;
  return error instanceof Error ? error.message : "command failed";
}

function bufferText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString("utf8");
  return "";
}

export function loadManifest(root: string): LoadedManifest {
  const empty: LoadedManifest = { parsed: false, files: [], links: [], agents: [], problems: [] };
  const manifestPath = resolve(root, MANIFEST);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    empty.problems.push(`${MANIFEST}: ${error instanceof Error ? error.message : "could not be read"}`);
    return empty;
  }
  if (!isRecord(parsed)) {
    empty.problems.push(`${MANIFEST}: expected an object`);
    return empty;
  }
  const files = parsed.files;
  const links = parsed.links;
  const agents = parsed.agents;
  if (!Array.isArray(files)) empty.problems.push(`${MANIFEST}: files is not an array`);
  if (!Array.isArray(links)) empty.problems.push(`${MANIFEST}: links is not an array`);
  if (!Array.isArray(agents)) empty.problems.push(`${MANIFEST}: agents is not an array`);
  if (!Array.isArray(files) || !Array.isArray(links) || !Array.isArray(agents)) return empty;

  const loaded: LoadedManifest = { parsed: true, files: [], links: [], agents: [], problems: [] };
  const seenFiles = new Set<string>();
  files.forEach((value, index) => {
    const entry = recordedEntry(value, index);
    if (typeof entry === "string") {
      loaded.problems.push(entry);
      return;
    }
    if (seenFiles.has(entry.path)) {
      loaded.problems.push(`${entry.path}: recorded more than once in files`);
      return;
    }
    seenFiles.add(entry.path);
    loaded.files.push(entry);
  });
  const seenLinks = new Set<string>();
  links.forEach((value, index) => {
    const entry = linkRecord(value, index);
    if (typeof entry === "string") {
      loaded.problems.push(entry);
      return;
    }
    if (seenLinks.has(entry.path)) {
      loaded.problems.push(`${entry.path}: recorded more than once in links`);
      return;
    }
    seenLinks.add(entry.path);
    loaded.links.push(entry);
  });
  agents.forEach((value, index) => {
    const entry = agentRecord(value, index);
    if (typeof entry === "string") loaded.problems.push(entry);
    else loaded.agents.push(entry);
  });
  return loaded;
}

function recordedEntry(value: unknown, index: number): RecordedEntry | string {
  if (!isRecord(value)) return `${MANIFEST}: files[${String(index)}] is not an object`;
  const path = value.path;
  const type = value.type;
  const digest = value.sha256;
  if (typeof path !== "string" || !repoPath(path)) return `${MANIFEST}: files[${String(index)}] has no repository path`;
  if (typeof digest !== "string" || !SHA256.test(digest)) return `${path}: sha256 is not 64 lowercase hex characters`;
  const gitBlob = optionalHex(value.git_blob_sha, GIT_BLOB);
  if (!gitBlob.ok) return `${path}: git_blob_sha is not 40 lowercase hex characters`;
  if (type === "file") {
    if (typeof value.bytes !== "number" || !Number.isInteger(value.bytes) || value.bytes < 0) {
      return `${path}: byte length is missing`;
    }
    const entry: RecordedFile = { path, type: "file", sha256: digest, bytes: value.bytes };
    if (gitBlob.value !== undefined) entry.git_blob_sha = gitBlob.value;
    return entry;
  }
  if (type === "symlink") {
    if (typeof value.target !== "string" || value.target.length === 0) return `${path}: symlink target is missing`;
    const entry: RecordedSymlink = { path, type: "symlink", sha256: digest, target: value.target };
    if (gitBlob.value !== undefined) entry.git_blob_sha = gitBlob.value;
    return entry;
  }
  return `${path}: type must be file or symlink`;
}

function optionalHex(value: unknown, pattern: RegExp): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value === "string" && pattern.test(value)) return { ok: true, value };
  return { ok: false };
}

function linkRecord(value: unknown, index: number): LinkRecord | string {
  if (!isRecord(value)) return `${MANIFEST}: links[${String(index)}] is not an object`;
  const path = value.path;
  const target = value.target;
  if (typeof path !== "string" || !repoPath(path)) return `${MANIFEST}: links[${String(index)}] has no repository path`;
  if (typeof target !== "string") return `${path}: link target is missing`;
  return { path, target };
}

function agentRecord(value: unknown, index: number): AgentRecord | string {
  if (!isRecord(value)) return `${MANIFEST}: agents[${String(index)}] is not an object`;
  const name = typeof value.name === "string" && value.name.length > 0 ? value.name : `agents[${String(index)}]`;
  const fields = [
    "claude_source_path",
    "claude_path",
    "claude_sha256",
    "codex_source_path",
    "codex_path",
    "codex_sha256",
  ] as const;
  const record: Record<string, string> = {};
  for (const field of fields) {
    const fieldValue = value[field];
    if (typeof fieldValue !== "string" || fieldValue.length === 0) return `${name}: ${field} is missing`;
    record[field] = fieldValue;
  }
  if (!SHA256.test(record.claude_sha256 ?? "") || !SHA256.test(record.codex_sha256 ?? "")) {
    return `${name}: export sha256 is not 64 lowercase hex characters`;
  }
  const claudeSource = record.claude_source_path;
  const claudePath = record.claude_path;
  const claudeSha = record.claude_sha256;
  const codexSource = record.codex_source_path;
  const codexPath = record.codex_path;
  const codexSha = record.codex_sha256;
  if (
    claudeSource === undefined ||
    claudePath === undefined ||
    claudeSha === undefined ||
    codexSource === undefined ||
    codexPath === undefined ||
    codexSha === undefined
  ) {
    return `${name}: export path is missing`;
  }
  return {
    name,
    claude_source_path: claudeSource,
    claude_path: claudePath,
    claude_sha256: claudeSha,
    codex_source_path: codexSource,
    codex_path: codexPath,
    codex_sha256: codexSha,
  };
}

export function checkRecordedFiles(root: string, files: readonly RecordedEntry[]): string[] {
  const rootReal = realpathSync(root);
  const problems: string[] = [];
  for (const entry of files) {
    if (entry.type === "file")
      checkRegularFile(rootReal, entry.path, entry.sha256, entry.bytes, entry.git_blob_sha, problems);
    else checkRecordedSymlink(rootReal, entry, problems);
  }
  return problems;
}

function checkRegularFile(
  rootReal: string,
  path: string,
  digest: string,
  bytes: number | undefined,
  gitBlob: string | undefined,
  problems: string[],
): void {
  if (!repoPath(path)) {
    problems.push(`${path}: path leaves the repository`);
    return;
  }
  const abs = resolve(rootReal, path);
  let stat;
  try {
    stat = lstatSync(abs);
  } catch (error) {
    problems.push(`${path}: recorded file is missing (${error instanceof Error ? error.message : "missing"})`);
    return;
  }
  if (!stat.isFile()) {
    problems.push(`${path}: recorded file is not a regular file`);
    return;
  }
  let real: string;
  try {
    real = realpathSync(abs);
  } catch (error) {
    problems.push(`${path}: recorded file does not resolve (${error instanceof Error ? error.message : "missing"})`);
    return;
  }
  if (!isInside(rootReal, real)) {
    problems.push(`${path}: resolves outside the repository`);
    return;
  }
  const body = readFileSync(abs);
  if (sha256(body) !== digest) problems.push(`${path}: sha256 is ${sha256(body)}, manifest records ${digest}`);
  if (bytes !== undefined && body.length !== bytes) {
    problems.push(`${path}: byte length is ${String(body.length)}, manifest records ${String(bytes)}`);
  }
  if (gitBlob !== undefined && gitBlobSha1(body) !== gitBlob) {
    problems.push(`${path}: git blob is ${gitBlobSha1(body)}, manifest records ${gitBlob}`);
  }
}

function checkRecordedSymlink(rootReal: string, entry: RecordedSymlink, problems: string[]): void {
  const actual = readSymlink(rootReal, entry.path, problems);
  if (actual === undefined) return;
  if (actual !== entry.target) {
    problems.push(`${entry.path}: symlink target is ${actual}, manifest records ${entry.target}`);
  }
  if (sha256(actual) !== entry.sha256) {
    problems.push(`${entry.path}: sha256 is ${sha256(actual)}, manifest records ${entry.sha256}`);
  }
  if (entry.git_blob_sha !== undefined) {
    const blob = gitBlobSha1(Buffer.from(actual));
    if (blob !== entry.git_blob_sha)
      problems.push(`${entry.path}: git blob is ${blob}, manifest records ${entry.git_blob_sha}`);
  }
  checkLinkContainment(rootReal, entry.path, actual, problems);
}

export function checkLinks(root: string, links: readonly LinkRecord[]): string[] {
  const rootReal = realpathSync(root);
  const problems: string[] = [];
  for (const link of links) {
    if (!repoPath(link.path)) {
      problems.push(`${link.path}: path leaves the repository`);
      continue;
    }
    const actual = readSymlink(rootReal, link.path, problems);
    if (actual === undefined) continue;
    if (actual !== link.target)
      problems.push(`${link.path}: symlink target is ${actual}, manifest records ${link.target}`);
    checkLinkContainment(rootReal, link.path, actual, problems);
  }
  return problems;
}

function readSymlink(rootReal: string, path: string, problems: string[]): string | undefined {
  const abs = resolve(rootReal, path);
  let stat;
  try {
    stat = lstatSync(abs);
  } catch (error) {
    problems.push(`${path}: recorded symlink is missing (${error instanceof Error ? error.message : "missing"})`);
    return undefined;
  }
  if (!stat.isSymbolicLink()) {
    problems.push(`${path}: recorded link is not a symlink`);
    return undefined;
  }
  return readlinkSync(abs);
}

function checkLinkContainment(rootReal: string, path: string, target: string, problems: string[]): void {
  if (!isRelativeTarget(target)) {
    problems.push(`${path}: symlink target is not a relative path`);
    return;
  }
  const lexical = resolve(dirname(resolve(rootReal, path)), target);
  if (!isInside(rootReal, lexical)) {
    problems.push(`${path}: symlink target resolves outside the repository`);
    return;
  }
  try {
    const real = realpathSync(resolve(rootReal, path));
    if (!isInside(rootReal, real)) problems.push(`${path}: symlink target resolves outside the repository`);
  } catch (error) {
    problems.push(`${path}: symlink target does not resolve (${error instanceof Error ? error.message : "missing"})`);
  }
}

export function checkSymlinkCoverage(
  discovered: readonly string[],
  links: readonly LinkRecord[],
  files: readonly RecordedEntry[],
): string[] {
  const recorded = new Set(links.map((link) => link.path));
  const problems: string[] = [];
  for (const path of discovered) {
    if (recorded.has(path)) continue;
    if (OWASP_REFERENCE_LINKS.has(path)) {
      const entry = files.find((file) => file.path === path && file.type === "symlink");
      if (entry === undefined)
        problems.push(`${path}: documented OWASP references symlink must be recorded in files[]`);
      continue;
    }
    problems.push(`${path}: symlink is not recorded in links[]`);
  }
  return problems;
}

export function checkAgents(root: string, agents: readonly AgentRecord[]): string[] {
  const rootReal = realpathSync(root);
  const problems: string[] = [];
  for (const agent of agents) {
    const copies = [
      [agent.claude_source_path, agent.claude_sha256],
      [agent.claude_path, agent.claude_sha256],
      [agent.codex_source_path, agent.codex_sha256],
      [agent.codex_path, agent.codex_sha256],
    ] as const;
    for (const [path, digest] of copies) {
      if (!repoPath(path)) {
        problems.push(`${agent.name}: ${path} leaves the repository`);
        continue;
      }
      checkRegularFile(rootReal, path, digest, undefined, undefined, problems);
    }
  }
  return problems;
}

export function discoverSymlinks(root: string): { ok: true; paths: string[] } | { ok: false; error: string } {
  const indexed = gitText(root, ["ls-files", "-s", "-z"]);
  if (!indexed.ok) return indexed;
  const paths = new Set<string>();
  for (const record of indexed.text.split("\0")) {
    if (record.length === 0) continue;
    const tab = record.indexOf("\t");
    if (tab < 1) return { ok: false, error: "git ls-files returned a record without a path" };
    const mode = record.slice(0, tab).split(" ")[0];
    if (mode === "120000") paths.add(record.slice(tab + 1));
  }
  const others = gitText(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (!others.ok) return others;
  for (const path of others.text.split("\0")) {
    if (path.length === 0 || !repoPath(path)) continue;
    const abs = resolve(root, path);
    let linked = false;
    try {
      linked = lstatSync(abs).isSymbolicLink();
    } catch (error) {
      if (!(error instanceof Error)) return { ok: false, error: `${path}: could not be read` };
    }
    if (linked) paths.add(path);
  }
  return { ok: true, paths: [...paths].sort() };
}

function gitText(root: string, args: readonly string[]): { ok: true; text: string } | { ok: false; error: string } {
  try {
    const text = execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    return { ok: true, text };
  } catch (error) {
    return { ok: false, error: `git ${args.join(" ")} failed: ${errorText(error)}` };
  }
}

export function checkExportClients(root: string): string[] {
  const script = resolve(root, EXPORT_CLIENTS);
  try {
    execFileSync("python3", [script, "--check"], { cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024 });
    return [];
  } catch (error) {
    return [`export-clients.py --check failed: ${errorText(error)}`];
  }
}

export function verifyAgentAssets(root: string): string[] {
  let rootReal: string;
  try {
    rootReal = realpathSync(root);
  } catch (error) {
    return [`repository root is not available (${error instanceof Error ? error.message : "missing"})`];
  }
  const loaded = loadManifest(rootReal);
  const problems = [...loaded.problems];
  if (loaded.parsed) {
    problems.push(...checkRecordedFiles(rootReal, loaded.files));
    problems.push(...checkLinks(rootReal, loaded.links));
    problems.push(...checkAgents(rootReal, loaded.agents));
    const discovered = discoverSymlinks(rootReal);
    if (!discovered.ok) problems.push(discovered.error);
    else problems.push(...checkSymlinkCoverage(discovered.paths, loaded.links, loaded.files));
  }
  problems.push(...checkExportClients(rootReal));
  return problems;
}

function main(): void {
  const problems = verifyAgentAssets(process.cwd());
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write("Agent asset manifest, discovery links, specialist exports, and MCP clients match\n");
}

if (import.meta.main) main();
