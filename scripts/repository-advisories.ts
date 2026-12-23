// Asks GitHub for the security advisories that the projects we use publish in their own repositories, and compares
// them with the versions we run. `bun audit` and OSV miss an advisory that has no CVE, and neither knows our images.
// The list is repository-advisories.json. With GITHUB_TOKEN, any read-only one, GitHub counts the requests for that
// token; without it, 60 an hour for each address. What it could not ask is "not checked", and that fails the check. A finding is judged in the
// list too, for one version of one thing, unlike an OSV exception, which holds for an id at any version.
// https://docs.github.com/en/rest/security-advisories/repository-advisories
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lockedPackages } from "./release-age.ts";

const LIST = "scripts/repository-advisories.json";
const GITHUB = "https://api.github.com";
const MAX_PAGES = 5;

/** One thing we run from a repository. No version means that nobody knows it, so every advisory is for a reader. */
type Hold = { name: string; version: string | undefined; npm: boolean };
export type Source = { repository: string; holds: Hold[] };
type Applies = {
  id: string;
  severity: string;
  summary: string;
  hold: Hold;
  triaged: boolean;
  says?: string;
  unread?: string;
};
export type Row = { source: Source; published: number; applies: Applies[]; unchecked?: string };
type Elsewhere = { image: string; where: string };
/** Why a finding does not count, until a day; `of` is a name and version as the table shows them. */
type Exception = { id: string; of: string; until: string; reason: string };
/** A version we know to be affected, whatever range the advisory names, and who decides about it. */
type Known = { id: string; of: string; says: string };
export type Judged = { exceptions: readonly Exception[]; known: readonly Known[] };

type Vulnerability = { ecosystem: string; name: string; range: string; patched: string };
type Advisory = { id: string; severity: string; summary: string; vulnerabilities: Vulnerability[] };

const VERSION = /^v?(\d+)\.(\d+)(?:\.(\d+))?(-[0-9A-Za-z.-]+)?$/;
/** A version with three numbers and no "v", or undefined when the text is not one. */
function versionOf(text: string): string | undefined {
  const found = VERSION.exec(text.trim());
  return found ? `${found[1]}.${found[2]}.${found[3] ?? "0"}${found[4] ?? ""}` : undefined;
}

type Bound = { operator: string; version: string };
/** A range of at most one lower and one upper bound, or one exact version. Anything else is not read as a range. */
function boundsOf(range: string): Bound[] | undefined {
  const bounds: Bound[] = [];
  for (const part of range.split(",")) {
    const [, operator = "", text = ""] = /^\s*(<=|>=|<|>|=)\s*(\S+)\s*$/.exec(part) ?? [];
    const version = versionOf(text);
    if (version === undefined || bounds.some((bound) => bound.operator[0] === operator[0])) return undefined;
    bounds.push({ operator, version });
  }
  return bounds.length === 2 && bounds.some(({ operator }) => operator === "=") ? undefined : bounds;
}

function within(version: string, { operator, version: bound }: Bound): boolean {
  const order = Bun.semver.order(version, bound);
  if (order === 0) return operator.includes("=");
  return operator.startsWith(order < 0 ? "<" : ">");
}

const NAMED = /(<=|>=|<|>|=|≤|≥)?\s*(?:[a-z]+-|v)?(\d+(?:\.\d+){0,2})(?:-?(?:alpha|beta|rc|next|canary)[\w.]*)?/gi;
/**
 * Whether a range is over before our version however it is meant: it names only older versions, each lower bound has an
 * upper one after it, and it holds no other words. Every other range `boundsOf` cannot read goes to a reader.
 */
function isPast(version: string, range: string): boolean {
  const named = [...range.matchAll(NAMED)].map(([, operator = "", number = ""]) => {
    const [major, minor = "0", patch = "0"] = number.split(".");
    return { opens: /^[>≥]/.test(operator), version: `${major}.${minor}.${patch}` };
  });
  const rest = range.replaceAll(NAMED, " ").replaceAll(/\band (?:below|earlier|prior)\b|\bthrough\b|\bto\b/gi, " ");
  if (named.length === 0 || /[^\s,;|-]/.test(rest)) return false;
  return (
    named.every((one) => Bun.semver.order(one.version, version) < 0) &&
    named.every(
      (from, at) =>
        !from.opens || named.slice(at).some((to) => !to.opens && Bun.semver.order(from.version, to.version) <= 0),
    )
  );
}

/** A fix in our own release line that we already have, for projects that patch several lines at once. */
function hasFix(version: string, patched: string): boolean {
  const line = (text: string) => text.split(".", 2).join(".");
  return patched
    .split(",")
    .map(versionOf)
    .some((fix) => fix !== undefined && line(fix) === line(version) && Bun.semver.order(fix, version) <= 0);
}

type Verdict = "applies" | "does not" | "unread";
function verdict({ version }: Hold, { range, patched }: Vulnerability): Verdict {
  if (version === undefined) return "unread";
  const bounds = boundsOf(range);
  if (bounds === undefined) return isPast(version, range) ? "does not" : "unread";
  return bounds.every((bound) => within(version, bound)) && !hasFix(version, patched) ? "applies" : "does not";
}

/** An npm entry with another package's name is that package's; an entry of any other kind may mean ours. */
const concerns = (hold: Hold, { ecosystem, name }: Vulnerability): boolean =>
  !hold.npm || ecosystem !== "npm" || name === "" || name === hold.name;

const label = ({ name, version }: Hold): string => `${name} ${version ?? "(version unknown)"}`;

function applying(source: Source, advisories: readonly Advisory[], { exceptions, known }: Judged): Applies[] {
  const found = advisories.flatMap(({ id, severity, summary, vulnerabilities }) =>
    source.holds.flatMap((hold): Applies[] => {
      const about = vulnerabilities.filter((vulnerability) => concerns(hold, vulnerability));
      const triaged = exceptions.some(
        (one) => one.id === id && one.of === label(hold) && Date.parse(one.until) > Date.now(),
      );
      const says = known.find((one) => one.id === id && one.of === label(hold))?.says;
      const finding = { id, severity, summary, hold, triaged, ...(says !== undefined && { says }) };
      if (says !== undefined || about.some((vulnerability) => verdict(hold, vulnerability) === "applies"))
        return [finding];
      const unread = about.filter((vulnerability) => verdict(hold, vulnerability) === "unread");
      return unread.length === 0
        ? []
        : [{ ...finding, unread: unread.map(({ range }) => range || "no range").join("; ") }];
    }),
  );
  const gone = known.flatMap(({ id, of, says }) =>
    source.holds
      .filter((hold) => label(hold) === of && !found.some((one) => one.id === id && one.hold === hold))
      .map((hold) => ({ id, severity: "", summary: "not in the answer now", hold, triaged: false, says })),
  );
  return [...found, ...gone];
}

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The published advisories in an answer, or undefined when it is not a list of advisories. */
function advisoriesIn(body: unknown): Advisory[] | undefined {
  if (!Array.isArray(body)) return undefined;
  const found: Advisory[] = [];
  for (const entry of body as unknown[]) {
    if (!isRecord(entry) || text(entry.ghsa_id) === "" || !Array.isArray(entry.vulnerabilities)) return undefined;
    if (text(entry.withdrawn_at) !== "") continue;
    const listed = (entry.vulnerabilities as unknown[]).filter(isRecord).map((vulnerability) => {
      const about = isRecord(vulnerability.package) ? vulnerability.package : {};
      const range = text(vulnerability.vulnerable_version_range);
      return {
        ecosystem: text(about.ecosystem),
        name: text(about.name),
        range,
        patched: text(vulnerability.patched_versions),
      };
    });
    const vulnerabilities = listed.length > 0 ? listed : [{ ecosystem: "", name: "", range: "", patched: "" }];
    found.push({
      id: text(entry.ghsa_id),
      severity: text(entry.severity),
      summary: text(entry.summary),
      vulnerabilities,
    });
  }
  return found;
}

const nextPage = (link: string | null): string | undefined => /<([^>]+)>;\s*rel="next"/.exec(link ?? "")?.[1];
const isLimit = ({ status, headers }: Response): boolean =>
  status === 429 || (status === 403 && (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after")));

/** The headers of one request; the token goes to GitHub's API alone. */
export function headersFor(url: string, token: string | undefined): Record<string, string> {
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  const mayHaveIt = token !== undefined && token !== "" && new URL(url).origin === GITHUB;
  return mayHaveIt ? { ...headers, authorization: `Bearer ${token}` } : headers;
}

type Github = { api?: string; token?: string | undefined };
type Answer = { advisories: Advisory[]; unchecked?: string; limited?: true };
async function ask(repository: string, { api = GITHUB, token }: Github): Promise<Answer> {
  const advisories: Advisory[] = [];
  let url: string | undefined = `${api}/repos/${repository}/security-advisories?per_page=100&state=published`;
  for (let page = 0; url !== undefined; page += 1) {
    if (page === MAX_PAGES) return { advisories, unchecked: `more than ${MAX_PAGES} pages` };
    if (new URL(url).origin !== new URL(api).origin)
      return { advisories, unchecked: "the next page is on another host" };
    let response: Response;
    let body: unknown;
    try {
      const headers = headersFor(url, token);
      response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
      if (isLimit(response)) return { advisories, unchecked: "rate limit", limited: true };
      if (!response.ok) return { advisories, unchecked: `GitHub answered ${response.status}` };
      body = await response.json();
    } catch {
      return { advisories, unchecked: "no readable answer" };
    }
    const found = advisoriesIn(body);
    if (found === undefined) return { advisories, unchecked: "the answer is not a list of advisories" };
    advisories.push(...found);
    url = nextPage(response.headers.get("link"));
  }
  return { advisories };
}

/** Asks about each source in turn. A rate limit ends the asking, and the rest is not checked. */
export async function check(sources: readonly Source[], judged: Judged, github: Github = {}): Promise<Row[]> {
  const rows: Row[] = [];
  let limited = false;
  for (const source of sources) {
    const answer: Answer = limited ? { advisories: [], unchecked: "rate limit" } : await ask(source.repository, github);
    limited ||= answer.limited === true;
    rows.push({
      source,
      published: answer.advisories.length,
      applies: applying(source, answer.advisories, judged),
      ...(answer.unchecked !== undefined && { unchecked: answer.unchecked }),
    });
  }
  return rows;
}

/** 1 when a finding has no exception, and when any repository could not be read to the end. */
export const exitCode = (rows: readonly Row[]): 0 | 1 =>
  rows.some(({ applies, unchecked }) => unchecked !== undefined || applies.some(({ triaged }) => !triaged)) ? 1 : 0;

const cell = (value: string): string => value.replaceAll(/[\r\n]+/g, " ").replaceAll("|", "\\|");
function finding({ id, severity, summary, hold, triaged, says = "", unread }: Applies): string {
  const read = unread === undefined ? "" : `read it: ${unread}`;
  const state = [triaged ? "triaged" : says, read].filter(Boolean).join("; ");
  return `${id}${state === "" ? "" : ` (${state})`} ${severity || "unrated"}, ${label(hold)}: ${summary}`;
}

export function summary(rows: readonly Row[], elsewhere: readonly Elsewhere[]): string {
  const lines = [
    "## Advisories published in repositories",
    "",
    "| Repository | We run | Published | Result |",
    "| --- | --- | --- | --- |",
  ];
  for (const { source, published, applies, unchecked } of rows) {
    const results = [
      ...(unchecked === undefined ? [] : [`**not checked: ${unchecked}**`]),
      ...applies.map(finding),
      ...(unchecked === undefined && applies.length === 0 ? ["none applies"] : []),
    ];
    const cells = [source.repository, source.holds.map(label).join(", "), String(published), results.join("<br>")];
    lines.push(`| ${cells.map(cell).join(" | ")} |`);
  }
  const missed = rows.filter(({ unchecked }) => unchecked !== undefined).length;
  lines.push("", `${rows.length - missed} repositories checked, ${missed} not checked.`);
  for (const { image, where } of elsewhere) lines.push(`Not covered here: ${image}, see ${where}`);
  return `${lines.join("\n")}\n`;
}

type Image = { name: string; tag: string | undefined; digest: string | undefined };
const IMAGE =
  /^\s*(?:FROM\s+|image:\s*(?:&\S+\s+)?)([a-z][\w./-]*)(?::([\w.-]+))?(?:@(sha256:[0-9a-f]{64}))?(?:\s|$)/gm;
/** Images we build ourselves (`unset/` on K3s); Synapse is not among them, since its version is the upstream one. */
const OURS = /^(?:ghcr\.io\/unset-sh\/|unset\/|unset-(?!local-synapse$))/;

/** Each image that a Compose file or a Dockerfile of ours names and somebody else makes. */
export function deployedImages(root: string): Image[] {
  const images = new Map<string, Image>();
  for (const pattern of ["compose.yaml", "deploy/**/*.yaml", "{apps,deploy,packages}/**/Dockerfile"]) {
    for (const file of new Bun.Glob(pattern).scanSync({ cwd: root })) {
      if (file.includes("node_modules/")) continue;
      for (const [, name = "", tag, digest] of readFileSync(join(root, file), "utf8").matchAll(IMAGE)) {
        if (!OURS.test(name)) images.set(`${name}:${tag}@${digest}`, { name, tag, digest });
      }
    }
  }
  return [...images.values()];
}

type ListedPackages = { repository: string; names: string[] };
type ListedImage = { repository: string; image: string; digest?: string; version?: string; package?: string };
type List = { packages: ListedPackages[]; images: ListedImage[]; elsewhere: Elsewhere[] } & Judged;

/** The list with the versions we run now. It throws on a line that matches nothing we run, so the list cannot age. */
export function readSources(root: string): { sources: Source[]; elsewhere: Elsewhere[]; judged: Judged } {
  const list = JSON.parse(readFileSync(join(root, LIST), "utf8")) as List;
  const locked = lockedPackages(readFileSync(join(root, "bun.lock"), "utf8")).registry;
  const images = deployedImages(root);
  const sources = new Map<string, Source>();
  const add = (repository: string, holds: Hold[]) => {
    const source = sources.get(repository) ?? { repository, holds: [] };
    source.holds.push(...holds);
    sources.set(repository, source);
  };
  for (const { repository, names } of list.packages) {
    for (const name of names) {
      const holds = locked.filter((entry) => entry.name === name).map(({ version }) => ({ name, version, npm: true }));
      if (holds.length === 0) throw new Error(`${LIST}: bun.lock has no ${name}`);
      add(repository, holds);
    }
  }
  for (const listed of list.images) {
    const found = images.filter(({ name }) => name === listed.image);
    if (found.length === 0) throw new Error(`${LIST}: no file of ours runs ${listed.image}`);
    const versions = found.map(({ tag, digest }) => {
      if (listed.digest === undefined) return versionOf(/^v?\d+\.\d+\.\d+/.exec(tag ?? "")?.[0] ?? "");
      if (listed.digest !== digest) throw new Error(`${LIST}: ${listed.image} now runs ${digest}; name its version`);
      return listed.version;
    });
    const name = listed.package ?? listed.image;
    add(
      listed.repository,
      [...new Set(versions)].map((version) => ({ name, version, npm: listed.package !== undefined })),
    );
  }
  const { elsewhere, exceptions, known } = list;
  const run = new Set([...sources.values()].flatMap(({ holds }) => holds.map(label)));
  const old = [...exceptions, ...known].find(({ of }) => !run.has(of));
  if (old !== undefined) throw new Error(`${LIST}: ${old.id} is judged for ${old.of}, which we do not run`);
  return { sources: [...sources.values()], elsewhere, judged: { exceptions, known } };
}

async function main(): Promise<void> {
  const root = join(import.meta.dirname, "..");
  const { sources, elsewhere, judged } = readSources(root);
  const rows = await check(sources, judged, { token: process.env.GITHUB_TOKEN });
  const table = summary(rows, elsewhere);
  process.stdout.write(table);
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile !== undefined && summaryFile !== "") appendFileSync(summaryFile, table);
  process.exitCode = exitCode(rows);
}

if (import.meta.main) await main();
