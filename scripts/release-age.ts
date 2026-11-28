// Production dependencies wait 72 hours. A younger package is allowed only when it
// fixes an important vulnerability, or when it was already on staging before this
// rule and its temporary exception has not expired.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WAIT_MS = 72 * 60 * 60 * 1000;
const EXCEPTIONS_NAME = "release-age-exceptions.json";

type PackageJson = {
  dependencies?: Record<string, string>;
  workspaces?: { catalog?: Record<string, string>; packages?: string[] };
};

type AdoptedException = { name: string; version: string; removeAfter: string };
type VulnerabilityException = { name: string; version: string; advisory: string };
type Exceptions = { adoptedBeforeRule: AdoptedException[]; vulnerabilityFixes: VulnerabilityException[] };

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

const workspaceManifests = (root: string): string[] => {
  const rootManifest = readJson(join(root, "package.json")) as PackageJson;
  const patterns = rootManifest.workspaces?.packages ?? [];
  const files = [join(root, "package.json")];
  for (const pattern of patterns) {
    if (!pattern.endsWith("/*")) continue;
    const dir = join(root, pattern.slice(0, -2));
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifest = join(dir, entry.name, "package.json");
      try {
        readFileSync(manifest);
        files.push(manifest);
      } catch {
        // A workspace glob can include a folder that is not a package.
      }
    }
  }
  return files;
};

const productionDependencies = (root: string): Map<string, string> => {
  const rootManifest = readJson(join(root, "package.json")) as PackageJson;
  const catalog = rootManifest.workspaces?.catalog ?? {};
  const selected = new Map<string, string>();
  for (const manifestPath of workspaceManifests(root)) {
    const manifest = readJson(manifestPath) as PackageJson;
    for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
      const version = range === "catalog:" ? catalog[name] : range;
      if (!version || version.startsWith("workspace:") || version.startsWith("catalog:")) continue;
      selected.set(name, version);
    }
  }
  return selected;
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

const publishedAt = async (name: string, version: string): Promise<number> => {
  const response = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`);
  if (!response.ok) throw new Error(`npm returned ${response.status} for ${name}`);
  const body: unknown = await response.json();
  if (!isRecord(body) || !isRecord(body.time) || typeof body.time[version] !== "string") {
    throw new Error(`npm has no publish time for ${name}@${version}`);
  }
  const published = Date.parse(body.time[version]);
  if (Number.isNaN(published)) throw new Error(`npm publish time for ${name}@${version} is not a date`);
  return published;
};

const main = async (): Promise<number> => {
  const root = join(import.meta.dir, "..");
  const exceptions = loadExceptions(root);
  const problems: string[] = [];
  const now = Date.now();
  for (const [name, version] of productionDependencies(root)) {
    const published = await publishedAt(name, version);
    const adopted = exceptions.adoptedBeforeRule.find((entry) => entry.name === name && entry.version === version);
    const vulnerability = exceptions.vulnerabilityFixes.find(
      (entry) => entry.name === name && entry.version === version,
    );
    const decision = ageDecision(published, now, adopted, vulnerability);
    if (decision === "ok") continue;
    const when = new Date(published).toISOString();
    problems.push(
      decision === "expired-exception"
        ? `${name}@${version} was published ${when} and its temporary exception has expired`
        : `${name}@${version} was published ${when}, which is under 72 hours`,
    );
  }
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.stderr.write(
      "A production package waits 72 hours unless scripts/release-age-exceptions.json names the GHSA or CVE it fixes.\n",
    );
    return 1;
  }
  process.stdout.write("Production dependencies are at least 72 hours old, or are an allowed exception.\n");
  return 0;
};

if (import.meta.main) process.exit(await main());
