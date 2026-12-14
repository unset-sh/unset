// Watches the exact prerelease pins (release candidates and next builds), which advisory ranges and `bun audit` can
// miss. For each one: every OSV advisory ever filed for the package name, whether it is triaged in
// scripts/scan/osv-scanner.toml, and whether npm has a newer stable release. Writes a table to the job summary and
// fails on an advisory nobody triaged.

import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadWorkspaces } from "./affected-workspaces.ts";

export type Pin = { name: string; version: string; where: string };

export type Advisory = { id: string; aliases: string[] };

export type Row = Pin & { latest: string; newerStable: boolean; advisories: Advisory[]; untriaged: string[] };

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
const OSV_CONFIG = "scripts/scan/osv-scanner.toml";

type Manifest = Record<string, unknown>;

const isPrerelease = (spec: string): boolean => /^\d+\.\d+\.\d+-[0-9A-Za-z.-]+$/.test(spec);

function specs(value: unknown): [string, string][] {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string");
}

/** Exact prerelease versions in the root catalogs and every workspace's dependencies. */
export function prereleasePins(root: string): Pin[] {
  const pins: Pin[] = [];
  const read = (dir: string): Manifest => JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as Manifest;
  const rootManifest = read(".");
  const workspaces = rootManifest.workspaces as Manifest | undefined;
  const catalogs: [string, unknown][] = [["catalog", workspaces?.catalog]];
  for (const [name, catalog] of specs(workspaces?.catalogs)) catalogs.push([`catalogs.${name}`, catalog]);
  for (const [where, catalog] of catalogs) {
    for (const [name, version] of specs(catalog)) if (isPrerelease(version)) pins.push({ name, version, where });
  }
  for (const workspace of loadWorkspaces(root)) {
    const manifest = read(workspace.dir);
    for (const field of DEPENDENCY_FIELDS) {
      for (const [name, version] of specs(manifest[field])) {
        if (isPrerelease(version)) pins.push({ name, version, where: `${workspace.dir} ${field}` });
      }
    }
  }
  return pins.sort((a, b) => a.name.localeCompare(b.name));
}

type Triage = { id?: unknown; effectiveUntil?: { epochMilliseconds: number } };

/** Advisory ids triaged in osv-scanner.toml's [[IgnoredVulns]] whose effectiveUntil has not passed. */
export function triagedIds(toml: string, now = new Date()): Set<string> {
  const parsed = Bun.TOML.parse(toml) as { IgnoredVulns?: Triage[] };
  const current = (entry: Triage) =>
    entry.effectiveUntil === undefined || entry.effectiveUntil.epochMilliseconds > now.getTime();
  return new Set(
    (parsed.IgnoredVulns ?? []).flatMap((entry) => (typeof entry.id === "string" && current(entry) ? [entry.id] : [])),
  );
}

/** The newest stable release, ignoring prereleases. */
export function latestStable(versions: readonly string[]): string | undefined {
  const stable = versions.filter((version) => /^\d+\.\d+\.\d+$/.test(version));
  return stable.sort(Bun.semver.order).at(-1);
}

export function row(pin: Pin, versions: readonly string[], advisories: Advisory[], triaged: ReadonlySet<string>): Row {
  const latest = latestStable(versions) ?? "";
  const untriaged = advisories
    .filter((advisory) => ![advisory.id, ...advisory.aliases].some((id) => triaged.has(id)))
    .map((advisory) => advisory.id);
  return {
    ...pin,
    latest,
    newerStable: latest !== "" && Bun.semver.order(latest, pin.version) > 0,
    advisories,
    untriaged,
  };
}

export function summary(rows: readonly Row[]): string {
  const lines = [
    "## Prerelease pins",
    "",
    "| Package | Pinned | Where | Latest stable | Newer stable | Advisories | Untriaged |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const entry of rows) {
    lines.push(
      `| ${entry.name} | ${entry.version} | ${entry.where} | ${entry.latest || "none"} | ${entry.newerStable ? "yes" : "no"} | ${entry.advisories.length} | ${entry.untriaged.join(", ") || "none"} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

async function json(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return await response.json();
}

async function versionsOf(name: string): Promise<string[]> {
  const document = (await json(`https://registry.npmjs.org/${name.replace("/", "%2F")}`)) as {
    versions?: Record<string, unknown>;
  };
  return Object.keys(document.versions ?? {});
}

/** Every OSV advisory for the package name, with no version, so a prerelease outside the ranges still shows. */
async function advisoriesOf(name: string): Promise<Advisory[]> {
  const advisories: Advisory[] = [];
  let pageToken: string | undefined;
  do {
    const body = { package: { name, ecosystem: "npm" }, ...(pageToken === undefined ? {} : { page_token: pageToken }) };
    const page = (await json("https://api.osv.dev/v1/query", { method: "POST", body: JSON.stringify(body) })) as {
      vulns?: { id: string; aliases?: string[] }[];
      next_page_token?: string;
    };
    for (const vuln of page.vulns ?? []) advisories.push({ id: vuln.id, aliases: vuln.aliases ?? [] });
    pageToken = page.next_page_token;
  } while (pageToken !== undefined && pageToken !== "");
  return advisories;
}

async function main(): Promise<void> {
  const root = process.cwd();
  const triaged = triagedIds(readFileSync(join(root, OSV_CONFIG), "utf8"));
  const rows: Row[] = [];
  for (const pin of prereleasePins(root)) {
    const [versions, advisories] = await Promise.all([versionsOf(pin.name), advisoriesOf(pin.name)]);
    rows.push(row(pin, versions, advisories, triaged));
  }
  const table = summary(rows);
  process.stdout.write(table);
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile !== undefined && summaryFile !== "") appendFileSync(summaryFile, table);
  const untriaged = rows.filter((entry) => entry.untriaged.length > 0);
  if (untriaged.length > 0) {
    for (const entry of untriaged) {
      process.stderr.write(`${entry.name} ${entry.version}: triage ${entry.untriaged.join(", ")} in ${OSV_CONFIG}\n`);
    }
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
