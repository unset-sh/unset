// scripts/playwright-summary.ts, which full-stack.yml runs on Playwright's JSON report. The fixtures follow
// JSONReport in playwright 1.64.1 (types/testReporter.d.ts): suites nest, a spec holds one test per project, and a
// test a serial suite never reached is "skipped" although it was not expected to be.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "playwright-summary.ts");
const dir = mkdtempSync(join(tmpdir(), "playwright-summary-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Kind = "passed" | "expected failure" | "failed" | "flaky" | "skipped" | "did not run";

const tests: Record<Kind, object> = {
  passed: { status: "expected", expectedStatus: "passed", results: [{ status: "passed" }] },
  "expected failure": { status: "expected", expectedStatus: "failed", results: [{ status: "failed" }] },
  failed: { status: "unexpected", expectedStatus: "passed", results: [{ status: "failed" }] },
  flaky: { status: "flaky", expectedStatus: "passed", results: [{ status: "failed" }, { status: "passed" }] },
  skipped: { status: "skipped", expectedStatus: "skipped", results: [{ status: "skipped" }] },
  "did not run": { status: "skipped", expectedStatus: "passed", results: [{ status: "skipped" }] },
};

type Projects = Record<string, readonly Kind[]>;

const report = (projects: Projects, errors: readonly object[] = []): string => {
  const specs = Object.entries(projects).flatMap(([projectName, kinds]) =>
    kinds.map((kind, index) => ({
      title: `${kind} ${index}`,
      file: `${projectName}.e2e.ts`,
      line: 10 + index,
      tests: [{ projectName, ...tests[kind] }],
    })),
  );
  return JSON.stringify({
    config: { projects: Object.keys(projects).map((name) => ({ name })) },
    suites: [{ title: "file.e2e.ts", specs: [], suites: [{ title: "a group", specs }] }],
    errors,
  });
};

const summarise = async (content: string | null) => {
  const path = join(dir, `${crypto.randomUUID()}.json`);
  const output = join(dir, `${crypto.randomUUID()}.out`);
  if (content !== null) writeFileSync(path, content);
  writeFileSync(output, "");
  const child = Bun.spawn(["bun", script, path], {
    env: { ...process.env, GITHUB_OUTPUT: output },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, out, err, output: readFileSync(output, "utf8") };
};

const green: Projects = { chat: ["passed"], iphone: ["passed"] };

describe("playwright-summary.ts", () => {
  test("counts every outcome per project", async () => {
    const { code, out } = await summarise(
      report({
        chat: ["passed", "failed", "did not run", "did not run"],
        iphone: ["passed", "passed", "expected failure", "skipped", "flaky"],
      }),
    );
    expect(code).toBe(0);
    expect(out).toContain("| chat | 1 | 0 | 1 | 0 | 0 | 2 |");
    expect(out).toContain("| iphone | 2 | 1 | 0 | 1 | 1 | 0 |");
    expect(out).toContain("- failed: [chat] chat.e2e.ts:11 a group › failed 1");
    expect(out).toContain("- flaky: [iphone] iphone.e2e.ts:14 a group › flaky 4");
  });

  test("passes the other projects when only chat fails", async () => {
    const { output, out } = await summarise(report({ chat: ["failed", "did not run"], iphone: ["passed"] }));
    expect(output).toBe("non-chat=success\n");
    expect(out).toContain("Projects other than chat: passed");
  });

  test.each<[string, Projects]>([
    ["a failed test", { ...green, pixel: ["passed", "failed"] }],
    ["a test that did not run", { ...green, pixel: ["passed", "did not run"] }],
    ["a project where every test is skipped", { ...green, pixel: ["skipped"] }],
    ["a project with no tests", { ...green, pixel: [] }],
    ["no project other than chat", { chat: ["passed"] }],
    ["a failure in a project added later", { ...green, tablet: ["failed"] }],
  ])("fails the other projects on %s", async (_, projects) => {
    const { code, output, out } = await summarise(report(projects));
    expect(code).toBe(0);
    expect(output).toBe("non-chat=failure\n");
    expect(out).toContain("Projects other than chat: failed");
  });

  test("fails the other projects on an error outside any test, such as global setup", async () => {
    const { output, out } = await summarise(report(green, [{ message: "private detail" }]));
    expect(output).toBe("non-chat=failure\n");
    expect(out).toContain("1 error outside any test");
    expect(out).not.toContain("private detail");
  });

  test.each([
    ["missing", null],
    ["not JSON", "{"],
    ["not a report", "{}"],
  ])("fails and reports no verdict when the report is %s", async (_, content) => {
    const { code, output, err } = await summarise(content);
    expect(code).not.toBe(0);
    expect(output).toBe("");
    expect(err).not.toBe("");
  });
});
