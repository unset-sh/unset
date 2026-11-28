// Compares `bun audit --json` with the reviewed exceptions in audit-advisories.baseline.json.
// Bun reads bun.lock and posts it to each registry's advisory endpoint (https://bun.com/docs/pm/cli/audit).
// A new advisory id fails the check. An id that stays in the baseline after the registry stops reporting
// it does not. A date or "when the parent releases a fix" in the baseline is the next human review; it
// does not change the exit code. This script never runs `bun audit fix`.
//
// @unset-sh packages are installed from GitHub Packages, which has no advisory endpoint. Bun skips that
// scope. A skipped scope is not a clean audit when the audit command itself fails to return a report.

import { readFileSync } from "node:fs";
import { join } from "node:path";

const BASELINE_NAME = "audit-advisories.baseline.json";
const AUDIT_TIMEOUT_MS = 30_000;
const SERVICE_NOTE =
  "A missing advisory for @unset-sh packages is not a clean result when bun audit does not return a report.";
const REVISIT_WHEN_PARENT_FIXES = "when the parent releases a fix";
const GHSA = /GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/i;

export type AuditFinding = {
  advisory: string;
  packageName: string;
  severity: string;
  title: string;
  url: string;
};

export type BaselineException = {
  advisory: string;
  package: string;
  dependencyPath: string;
  reason: string;
  revisit: string;
};

export type Baseline = {
  exceptions: readonly BaselineException[];
};

export type InterpretedAudit =
  { kind: "report"; findings: readonly AuditFinding[] } | { kind: "service"; detail: string };

export type AuditDecision =
  | { kind: "pass"; reported: number; absent: readonly string[] }
  | { kind: "service"; detail: string }
  | { kind: "new"; findings: readonly AuditFinding[] };

type JsonRecord = Record<string, unknown>;

export function baselinePath(root: string): string {
  return join(root, "scripts", BASELINE_NAME);
}

export function loadBaseline(text: string): Baseline {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${BASELINE_NAME} is not JSON`);
  }
  if (!isRecord(parsed)) throw new Error(`${BASELINE_NAME} is not a JSON object`);
  const exceptions = parsed.exceptions;
  if (!Array.isArray(exceptions)) throw new Error(`${BASELINE_NAME} exceptions is not an array`);
  const seen = new Set<string>();
  const loaded: BaselineException[] = [];
  for (const entry of exceptions) {
    loaded.push(exception(entry, seen));
  }
  return { exceptions: loaded };
}

/**
 * Turns bun's stdout into advisory findings. Exit 1 with a real report is the vulnerable-lockfile
 * case. Anything that is not a package-to-advisory-array report fails closed, including an error
 * object, HTML, an empty body, or a non-zero exit with no findings.
 */
export function interpretAudit(stdout: string, exitCode: number): InterpretedAudit {
  const body = stdout.trim();
  if (body === "") {
    if (exitCode === 0) return { kind: "report", findings: [] };
    return { kind: "service", detail: `bun audit exited ${String(exitCode)} with an empty report. ${SERVICE_NOTE}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { kind: "service", detail: `bun audit exited ${String(exitCode)} with a non-JSON report. ${SERVICE_NOTE}` };
  }
  if (!isRecord(parsed)) {
    return {
      kind: "service",
      detail: `bun audit exited ${String(exitCode)} with a report that is not an object. ${SERVICE_NOTE}`,
    };
  }
  const findings: AuditFinding[] = [];
  for (const [packageName, value] of Object.entries(parsed)) {
    if (!Array.isArray(value)) {
      return {
        kind: "service",
        detail: `bun audit exited ${String(exitCode)} with a report that is not an advisory list. ${SERVICE_NOTE}`,
      };
    }
    for (const item of value) {
      const finding = findingFrom(packageName, item);
      if (finding === undefined) {
        return {
          kind: "service",
          detail: `bun audit exited ${String(exitCode)} with an advisory entry that has no id. ${SERVICE_NOTE}`,
        };
      }
      findings.push(finding);
    }
  }
  if (findings.length === 0 && exitCode !== 0) {
    return {
      kind: "service",
      detail: `bun audit exited ${String(exitCode)} without reporting an advisory. ${SERVICE_NOTE}`,
    };
  }
  return { kind: "report", findings };
}

/** A baseline id that the registry no longer reports is allowed. An id the baseline does not list is not. */
export function decide(findings: readonly AuditFinding[], baseline: Baseline): AuditDecision {
  const allowed = new Set(baseline.exceptions.map((entry) => entry.advisory));
  const reported = new Set(findings.map((finding) => finding.advisory));
  const novel = new Map<string, AuditFinding>();
  for (const finding of findings) {
    if (allowed.has(finding.advisory) || novel.has(finding.advisory)) continue;
    novel.set(finding.advisory, finding);
  }
  if (novel.size > 0) {
    const listed = [...novel.values()].sort(
      (a, b) => a.advisory.localeCompare(b.advisory) || a.packageName.localeCompare(b.packageName),
    );
    return { kind: "new", findings: listed };
  }
  const absent = [...allowed].filter((advisory) => !reported.has(advisory)).sort();
  return { kind: "pass", reported: reported.size, absent };
}

export function formatDecision(decision: AuditDecision): string {
  switch (decision.kind) {
    case "pass": {
      const absent =
        decision.absent.length === 0
          ? ""
          : `, ${String(decision.absent.length)} baseline ${decision.absent.length === 1 ? "advisory" : "advisories"} not in this report`;
      return `dependency advisories: ${String(decision.reported)} reported, 0 new${absent}\n`;
    }
    case "service":
      return `${decision.detail}\n`;
    case "new": {
      const lines = decision.findings.map(
        (finding) =>
          `  ${finding.packageName} ${finding.advisory} (${finding.severity || "unknown"}) ${finding.title}\n    ${finding.url || finding.advisory}`,
      );
      return `new dependency advisories:\n${lines.join("\n")}\nReviewed exceptions are listed in scripts/${BASELINE_NAME}.\n`;
    }
    default: {
      const unexpected: never = decision;
      throw new Error(`unexpected audit decision: ${JSON.stringify(unexpected)}`);
    }
  }
}

async function main(): Promise<void> {
  const root = join(import.meta.dirname, "..");
  let baseline: Baseline;
  try {
    baseline = loadBaseline(readFileSync(baselinePath(root), "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : "could not read the advisory baseline";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
    return;
  }
  const audit = await runBunAudit(root);
  const interpreted = interpretAudit(audit.stdout, audit.code);
  if (interpreted.kind === "service") {
    process.stderr.write(formatDecision(interpreted));
    const stderr = clip(audit.stderr);
    if (stderr !== "") process.stderr.write(`${stderr}\n`);
    process.exitCode = 1;
    return;
  }
  const decision = decide(interpreted.findings, baseline);
  if (decision.kind === "pass") {
    const stderr = clip(audit.stderr);
    if (stderr !== "") process.stderr.write(`${stderr}\n`);
    process.stdout.write(formatDecision(decision));
    return;
  }
  process.stderr.write(formatDecision(decision));
  process.exitCode = 1;
}

async function runBunAudit(root: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, "audit", "--json"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const timeout = setTimeout(() => proc.kill(), AUDIT_TIMEOUT_MS);
  try {
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    const code = await proc.exited;
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timeout);
  }
}

function exception(value: unknown, seen: Set<string>): BaselineException {
  if (!isRecord(value)) throw new Error(`${BASELINE_NAME} has an exception that is not an object`);
  const advisory = baselineGhsa(requiredString(value, "advisory"));
  if (advisory === undefined) throw new Error(`${BASELINE_NAME} has an advisory that is not a GHSA id`);
  if (seen.has(advisory)) throw new Error(`${BASELINE_NAME} lists ${advisory} more than once`);
  seen.add(advisory);
  const dependencyPath = requiredString(value, "dependencyPath");
  const reason = requiredString(value, "reason");
  const revisit = requiredString(value, "revisit");
  if (!acceptedRevisit(revisit)) {
    throw new Error(
      `${BASELINE_NAME} revisit for ${advisory} must be a YYYY-MM-DD date or "${REVISIT_WHEN_PARENT_FIXES}"`,
    );
  }
  return {
    advisory,
    package: requiredString(value, "package"),
    dependencyPath,
    reason,
    revisit,
  };
}

/** GitHub writes the id as `GHSA-` plus lowercase characters. */
function ghsaFromText(value: string): string | undefined {
  const match = GHSA.exec(value);
  if (match === null) return undefined;
  return `GHSA-${match[0].slice(5).toLowerCase()}`;
}

function baselineGhsa(value: string): string | undefined {
  const advisory = ghsaFromText(value);
  if (advisory === undefined || advisory.toLowerCase() !== value.toLowerCase()) return undefined;
  return advisory;
}

function acceptedRevisit(value: string): boolean {
  if (value === REVISIT_WHEN_PARENT_FIXES) return true;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function requiredString(entry: JsonRecord, field: string): string {
  const value = entry[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${BASELINE_NAME} exception is missing ${field}`);
  }
  return value.trim();
}

function findingFrom(packageName: string, value: unknown): AuditFinding | undefined {
  if (!isRecord(value)) return undefined;
  const url = typeof value.url === "string" ? value.url : "";
  const ghsa = ghsaFromText(url);
  const rawId = value.id;
  const numeric =
    typeof rawId === "number" && Number.isFinite(rawId)
      ? String(rawId)
      : typeof rawId === "string" && rawId.trim() !== ""
        ? rawId.trim()
        : undefined;
  const advisory = ghsa ?? numeric;
  if (advisory === undefined) return undefined;
  return {
    advisory,
    packageName,
    severity: typeof value.severity === "string" ? value.severity : "",
    title: typeof value.title === "string" ? value.title : "",
    url,
  };
}

function clip(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= 2000) return trimmed;
  return `${trimmed.slice(0, 2000)}\n…`;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : "advisory check failed";
    process.stderr.write(`${message}\n${SERVICE_NOTE}\n`);
    process.exitCode = 1;
  }
}
