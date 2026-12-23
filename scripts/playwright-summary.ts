// Writes Playwright's JSON report as a table per project for the job summary, and whether the projects other than
// chat passed as the step output non-chat (GITHUB_OUTPUT). The run's own verdict stays Playwright's exit code.
// Usage: bun scripts/playwright-summary.ts <report.json>

import { appendFileSync, readFileSync } from "node:fs";

// The parts read here of JSONReport, playwright 1.64.1 types/testReporter.d.ts.
type Test = {
  projectName: string;
  expectedStatus: string;
  status: "expected" | "unexpected" | "flaky" | "skipped";
  results: { status?: string }[];
};
type Suite = { title: string; specs: { title: string; file: string; line: number; tests: Test[] }[]; suites?: Suite[] };
type Report = { config: { projects: { name: string }[] }; suites: Suite[]; errors: unknown[] };

const COLUMNS = ["passed", "expected failures", "failed", "flaky", "skipped", "did not run"] as const;
type Outcome = (typeof COLUMNS)[number];

// "did not run" is what Playwright's own summary counts as such (didNotRun in its lib/runner/index.js).
function outcomeOf({ status, expectedStatus, results }: Test): Outcome {
  if (status === "unexpected") return "failed";
  // computeTestCaseOutcome ignores interrupted attempts, so "expected" and "flaky" can hold one.
  if (results.some((result) => result.status === "interrupted")) return "did not run";
  if (status === "flaky") return "flaky";
  if (status === "expected") return expectedStatus === "failed" ? "expected failures" : "passed";
  return results.length > 0 && expectedStatus === "skipped" ? "skipped" : "did not run";
}

// A file's own suite is titled with the file, which the location already says, so titles start below it.
function collect(suite: Suite, groups: string[]): { project: string; outcome: Outcome; name: string }[] {
  const own = suite.specs.flatMap((spec) =>
    spec.tests.map((test) => ({
      project: test.projectName,
      outcome: outcomeOf(test),
      name: `[${test.projectName}] ${spec.file}:${spec.line} ${[...groups, spec.title].join(" › ")}`,
    })),
  );
  return [...own, ...(suite.suites ?? []).flatMap((child) => collect(child, [...groups, child.title]))];
}

const [path] = process.argv.slice(2);
if (path === undefined) throw new Error("Usage: bun scripts/playwright-summary.ts <report.json>");

const report = JSON.parse(readFileSync(path, "utf8")) as Report;
const found = report.suites.flatMap((suite) => collect(suite, []));
// The configured projects, so one that matched no test still has its row.
const projects = [...new Set([...report.config.projects.map((p) => p.name), ...found.map((t) => t.project)])];
const count = (project: string, ...outcomes: Outcome[]): number =>
  found.filter((t) => t.project === project && outcomes.includes(t.outcome)).length;

// Every project that is not chat, so a new one counts without a change here.
const others = projects.filter((project) => project !== "chat");
const problems = [
  ...(others.length === 0 ? ["no project other than chat"] : []),
  ...others.flatMap((project) => [
    ...(count(project, "failed", "did not run") > 0 ? [`${project} has tests that failed or did not run`] : []),
    ...(count(project, "passed", "expected failures", "flaky") === 0 ? [`${project} ran no test`] : []),
  ]),
  // Global setup and teardown or a crashed worker: no project can be cleared of it.
  ...(report.errors.length > 0 ? [`${report.errors.length} error outside any test (see the log)`] : []),
];

const named = found.filter((t) => ["failed", "flaky", "did not run"].includes(t.outcome));
process.stdout.write(
  [
    "## Browser projects",
    "",
    `| project | ${COLUMNS.join(" | ")} |`,
    `| --- |${" ---: |".repeat(COLUMNS.length)}`,
    ...projects.map((project) => `| ${project} | ${COLUMNS.map((c) => count(project, c)).join(" | ")} |`),
    "",
    ...named.map((t) => `- ${t.outcome}: ${t.name}`),
    "",
    `Projects other than chat: ${problems.length === 0 ? "passed" : `failed: ${problems.join("; ")}`}`,
    "",
  ].join("\n"),
);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `non-chat=${problems.length === 0 ? "success" : "failure"}\n`);
}
