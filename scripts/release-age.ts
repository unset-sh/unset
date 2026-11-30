// Every package in bun.lock (production, development and transitive) waits 72 hours. A younger
// package is allowed only when it fixes an important vulnerability, or when it was already on
// staging before this rule and its temporary exception has not expired.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WAIT_MS = 72 * 60 * 60 * 1000;
const EXCEPTIONS_NAME = "release-age-exceptions.json";

type AdoptedException = { name: string; version: string; removeAfter: string };
type VulnerabilityException = { name: string; version: string; advisory: string };
export type Exceptions = { adoptedBeforeRule: AdoptedException[]; vulnerabilityFixes: VulnerabilityException[] };

export type AgeDecision = "ok" | "too-new" | "expired-exception";

export const ageDecision = (
  publishedMs: number,
  nowMs: number,
  adopted: AdoptedException | undefined,
  vulnerability: VulnerabilityException | undefined,
): AgeDecision => {
  if (nowMs - publishedMs >= WAIT_MS) return "ok";
  if (vulnerability) return "ok";
  if (adopted && nowMs < Date.parse(adopted.removeAfter)) return "ok";
  if (adopted) return "expired-exception";
  return "too-new";
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8")) as unknown;

export type LockedPackage = { name: string; version: string };

// Every resolved registry package in bun.lock: all workspaces, production and development, direct and
// transitive. The first element of each `packages` entry is "name@version" (the real package, also for an
// npm: alias). Workspace members and non-registry sources are not published on npm and are skipped.
export const lockedPackages = (lockText: string): LockedPackage[] => {
  const lock: unknown = Bun.JSONC.parse(lockText);
  if (!isRecord(lock) || !isRecord(lock.packages)) throw new Error("bun.lock has no packages table");
  const selected = new Map<string, LockedPackage>();
  for (const [key, entry] of Object.entries(lock.packages)) {
    const id = Array.isArray(entry) ? (entry[0] as unknown) : undefined;
    if (typeof id !== "string") throw new Error(`bun.lock entry ${key} has no package id`);
    const at = id.lastIndexOf("@");
    if (at <= 0) throw new Error(`bun.lock entry ${key} has an id without a version: ${id}`);
    const name = id.slice(0, at);
    const version = id.slice(at + 1);
    if (/^(workspace|link|file|github|git|git\+[a-z]+|https?|npm):/.test(version)) continue;
    selected.set(id, { name, version });
  }
  if (selected.size === 0) throw new Error("bun.lock lists no registry packages");
  return [...selected.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
};

const loadExceptions = (root: string): Exceptions => {
  const parsed = readJson(join(root, "scripts", EXCEPTIONS_NAME));
  if (!isRecord(parsed)) throw new Error(`${EXCEPTIONS_NAME} is not a JSON object`);
  const adopted = parsed.adoptedBeforeRule;
  const fixes = parsed.vulnerabilityFixes;
  if (!Array.isArray(adopted) || !Array.isArray(fixes)) {
    throw new Error(`${EXCEPTIONS_NAME} is missing adoptedBeforeRule or vulnerabilityFixes`);
  }
  return {
    adoptedBeforeRule: adopted.map((entry) => {
      if (
        !isRecord(entry) ||
        typeof entry.name !== "string" ||
        typeof entry.version !== "string" ||
        typeof entry.removeAfter !== "string"
      ) {
        throw new Error(`${EXCEPTIONS_NAME} has an adopted exception without name, version, and removeAfter`);
      }
      return { name: entry.name, version: entry.version, removeAfter: entry.removeAfter };
    }),
    vulnerabilityFixes: fixes.map((entry) => {
      if (
        !isRecord(entry) ||
        typeof entry.name !== "string" ||
        typeof entry.version !== "string" ||
        typeof entry.advisory !== "string" ||
        !/^(GHSA-|CVE-)/.test(entry.advisory)
      ) {
        throw new Error(`${EXCEPTIONS_NAME} vulnerability exception needs name, version, and a GHSA or CVE id`);
      }
      return { name: entry.name, version: entry.version, advisory: entry.advisory };
    }),
  };
};

type PublishTimes = (name: string) => Promise<Record<string, unknown>>;

const registryTimes: PublishTimes = async (name) => {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`);
      if (!response.ok) throw new Error(`npm returned ${response.status} for ${name}`);
      const body: unknown = await response.json();
      if (!isRecord(body) || !isRecord(body.time)) throw new Error(`npm has no publish times for ${name}`);
      return body.time;
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
};

export const findProblems = async (
  packages: LockedPackage[],
  exceptions: Exceptions,
  now: number,
  times: PublishTimes = registryTimes,
  concurrency = 8,
): Promise<string[]> => {
  const byName = new Map<string, string[]>();
  for (const { name, version } of packages) byName.set(name, [...(byName.get(name) ?? []), version]);
  const queue = [...byName];
  const problems: string[] = [];
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, versions] = next;
      const time = await times(name);
      for (const version of versions) {
        const published = typeof time[version] === "string" ? Date.parse(time[version]) : Number.NaN;
        // A version npm does not list, or lists without a date, cannot be shown to be old enough.
        if (Number.isNaN(published)) {
          problems.push(`${name}@${version} has no publish time on npm`);
          continue;
        }
        const adopted = exceptions.adoptedBeforeRule.find((e) => e.name === name && e.version === version);
        const vulnerability = exceptions.vulnerabilityFixes.find((e) => e.name === name && e.version === version);
        const decision = ageDecision(published, now, adopted, vulnerability);
        if (decision === "ok") continue;
        const when = new Date(published).toISOString();
        problems.push(
          decision === "expired-exception"
            ? `${name}@${version} was published ${when} and its temporary exception has expired`
            : `${name}@${version} was published ${when}, which is under 72 hours`,
        );
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return problems.sort();
};

const main = async (): Promise<number> => {
  const root = join(import.meta.dir, "..");
  const exceptions = loadExceptions(root);
  const packages = lockedPackages(readFileSync(join(root, "bun.lock"), "utf8"));
  const problems = await findProblems(packages, exceptions, Date.now());
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.stderr.write(
      "A locked package waits 72 hours unless scripts/release-age-exceptions.json names the GHSA or CVE it fixes.\n",
    );
    return 1;
  }
  process.stdout.write(`${packages.length} locked packages are at least 72 hours old, or are an allowed exception.\n`);
  return 0;
};

if (import.meta.main) process.exit(await main());
