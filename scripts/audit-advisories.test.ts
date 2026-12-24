import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lockedPackages } from "./release-age.ts";
import { decide, formatDecision, interpretAudit, loadBaseline } from "./audit-advisories.ts";

const repo = join(import.meta.dirname, "..");

/** `bun audit --json` on 2026-11-27, Bun 1.4.5, lockfile at f7c2ed4. esbuild was not reported. */
const observedReport = `{
  "ajv": [{"id": 1113715, "url": "https://github.com/advisories/GHSA-2g4f-4pwh-qvx6", "title": "ajv has ReDoS when using \`$data\` option", "severity": "moderate", "vulnerable_versions": ">=7.0.0-alpha.0 <8.18.0"}],
  "minimatch": [{"id": 1244623, "url": "https://github.com/advisories/GHSA-g3hv-75wg-m249", "title": "minimatch has potential denial of service via globparts amplification", "severity": "moderate", "vulnerable_versions": ">=7.0.0 <11.0.1"}],
  "zod": [{"id": 1243066, "url": "https://github.com/advisories/GHSA-mrhx-c7xc-m3w5", "title": "Zod can exhaust memory while validating oversized constrained collections", "severity": "high", "vulnerable_versions": "<4.6.6"}]
}`;

const baselineText = readFileSync(join(repo, "scripts/audit-advisories.baseline.json"), "utf8");

function findingsOf(stdout: string) {
  const interpreted = interpretAudit(stdout, 1);
  if (interpreted.kind !== "report") throw new Error(interpreted.detail);
  return interpreted.findings;
}

describe("advisory baseline", () => {
  test("records the six triaged advisories with a path and a revisit condition", () => {
    const baseline = loadBaseline(baselineText);
    const byId = new Map(baseline.exceptions.map((entry) => [entry.advisory, entry]));
    expect([...byId.keys()].sort()).toEqual([
      "GHSA-238p-pmpm-9mq7",
      "GHSA-2g4f-4pwh-qvx6",
      "GHSA-67mh-4wv8-2f99",
      "GHSA-c859-jr93-m5j4",
      "GHSA-g3hv-75wg-m249",
      "GHSA-mrhx-c7xc-m3w5",
    ]);
    for (const entry of baseline.exceptions) {
      expect(entry.dependencyPath.length).toBeGreaterThan(0);
      expect(entry.reason.length).toBeGreaterThan(0);
      expect(entry.revisit === "when the parent releases a fix" || /^\d{4}-\d{2}-\d{2}$/.test(entry.revisit)).toBe(
        true,
      );
    }
    expect(byId.get("GHSA-2g4f-4pwh-qvx6")?.dependencyPath).toContain("workspace:@unset-sh/brand > ajv@8.17.1");
    expect(byId.get("GHSA-238p-pmpm-9mq7")?.dependencyPath).toContain("svelte-streamdown@5.1.1 > katex@0.16.47");
    expect(byId.get("GHSA-67mh-4wv8-2f99")?.dependencyPath).toContain("esbuild@0.18.20");
    expect(byId.get("GHSA-g3hv-75wg-m249")?.dependencyPath).toContain("minimatch@10.2.6");
    expect(byId.get("GHSA-c859-jr93-m5j4")?.reason).toContain("Neither parent calls escape()");
    expect(byId.get("GHSA-mrhx-c7xc-m3w5")?.dependencyPath).toContain("zod@3.25.76");
    expect(byId.get("GHSA-mrhx-c7xc-m3w5")?.reason).toContain("Zod 4 is not forced");
  });

  test("the observed report matches the baseline, including the esbuild and katex advisories that are no longer reported", () => {
    const decision = decide(findingsOf(observedReport), loadBaseline(baselineText));
    expect(decision.kind).toBe("pass");
    if (decision.kind !== "pass") return;
    expect(decision.reported).toBe(3);
    // The 2026-11-27 report predates GHSA-c859-jr93-m5j4 (published 2026-12-01).
    expect(decision.absent).toEqual(["GHSA-238p-pmpm-9mq7", "GHSA-67mh-4wv8-2f99", "GHSA-c859-jr93-m5j4"]);
    expect(formatDecision(decision)).toContain("3 baseline advisories not in this report");
  });

  test("each entry names every version of its package that bun.lock holds", () => {
    const { registry } = lockedPackages(readFileSync(join(repo, "bun.lock"), "utf8"));
    const unnamed = loadBaseline(baselineText).exceptions.flatMap((entry) =>
      registry
        .filter(
          ({ name, version }) => name === entry.package && !`${entry.dependencyPath} ${entry.reason}`.includes(version),
        )
        .map(({ name, version }) => `${entry.advisory}: ${name} ${version}`),
    );
    expect(unnamed).toEqual([]);
  });

  test("a triaged advisory that disappears still passes", () => {
    const parsed: unknown = JSON.parse(observedReport);
    if (typeof parsed !== "object" || parsed === null || !("zod" in parsed)) {
      throw new Error("observed report has no zod advisory");
    }
    const { zod: _zod, ...withoutZod } = parsed;
    const decision = decide(findingsOf(JSON.stringify(withoutZod)), loadBaseline(baselineText));
    expect(decision.kind).toBe("pass");
    if (decision.kind !== "pass") return;
    expect(decision.absent).toContain("GHSA-mrhx-c7xc-m3w5");
    expect(decision.absent).toContain("GHSA-67mh-4wv8-2f99");
  });

  test("an advisory that is not in the baseline fails", () => {
    const extra = observedReport.replace(
      '"zod":',
      '"left-pad": [{"id": 1, "url": "https://github.com/advisories/GHSA-1111-2222-3333", "title": "new", "severity": "high"}], "zod":',
    );
    const decision = decide(findingsOf(extra), loadBaseline(baselineText));
    expect(decision.kind).toBe("new");
    if (decision.kind !== "new") return;
    expect(decision.findings.map((finding) => finding.advisory)).toEqual(["GHSA-1111-2222-3333"]);
    expect(formatDecision(decision)).toContain("scripts/audit-advisories.baseline.json");
  });

  test("rejects a baseline exception with no revisit condition", () => {
    expect(() =>
      loadBaseline(
        JSON.stringify({
          exceptions: [
            {
              advisory: "GHSA-2g4f-4pwh-qvx6",
              package: "ajv",
              dependencyPath: "ajv",
              reason: "triaged",
              revisit: "later",
            },
          ],
        }),
      ),
    ).toThrow(/revisit/);
  });
});

describe("advisory service failures", () => {
  test("empty output and a non-zero exit fails closed", () => {
    const interpreted = interpretAudit("", 1);
    expect(interpreted.kind).toBe("service");
    if (interpreted.kind !== "service") return;
    expect(interpreted.detail).toContain("@unset-sh");
  });

  test("a non-JSON body fails closed", () => {
    const interpreted = interpretAudit("<!DOCTYPE html><title>502</title>", 1);
    expect(interpreted.kind).toBe("service");
    if (interpreted.kind !== "service") return;
    expect(interpreted.detail).toContain("non-JSON");
    expect(interpreted.detail).toContain("@unset-sh");
  });

  test("a JSON error object fails closed even when the process exits 0", () => {
    const interpreted = interpretAudit('{"error":"Internal Server Error"}', 0);
    expect(interpreted.kind).toBe("service");
  });

  test("an empty advisory object with a non-zero exit fails closed", () => {
    expect(interpretAudit("{}", 1).kind).toBe("service");
    expect(interpretAudit("{}", 0)).toEqual({ kind: "report", findings: [] });
  });

  test("an advisory entry without an id fails closed", () => {
    expect(interpretAudit('{"ajv":[{"title":"missing id"}]}', 0).kind).toBe("service");
  });
});

describe("check wiring", () => {
  test("root CI and bun run check both run the advisory script through check:repo", () => {
    const command = "bun scripts/audit-advisories.ts";
    const pkg = readFileSync(join(repo, "package.json"), "utf8");
    const yml = readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8");
    const manifest: unknown = JSON.parse(pkg);
    if (typeof manifest !== "object" || manifest === null || !("scripts" in manifest)) {
      throw new Error("package.json has no scripts");
    }
    const scripts = manifest.scripts;
    if (
      typeof scripts !== "object" ||
      scripts === null ||
      !("check" in scripts) ||
      !("check:repo" in scripts) ||
      !("audit" in scripts)
    ) {
      throw new Error("package.json is missing check, check:repo or audit");
    }
    if (
      typeof scripts.audit !== "string" ||
      typeof scripts.check !== "string" ||
      typeof scripts["check:repo"] !== "string"
    ) {
      throw new Error("package.json check, check:repo and audit must be strings");
    }
    expect(scripts.audit).toBe(command);
    expect(scripts["check:repo"]).toContain(command);
    expect(scripts.check).toStartWith("bun run check:repo && ");
    expect(yml).toContain("command: bun run check:repo\n");
    expect(yml).not.toContain("bun audit fix");
  });
});
