import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const tracked = Bun.spawnSync(["git", "ls-files"], { cwd: ROOT })
  .stdout.toString()
  .split("\n")
  .filter((path) => path !== "" && !/^\.(agents|claude|codex|cursor)\//.test(path));
const manifests = tracked.filter((path) => path === "package.json" || path.endsWith("/package.json"));
const testFiles = tracked.filter((path) => /\.(test|e2e)\.tsx?$/.test(path));

const misnamed = (path: string) => /(\.spec|_test|_spec)\.[cm]?[jt]sx?$/.test(path);
const retriesInScript = (source: string) => /\bbun test\b[^"]*--retry/.test(source);
const retriesInTest = (source: string) => /\bretry:\s*\d/.test(source);

test("the scans below see the repository, and each finds what it forbids", () => {
  expect(manifests).toContain("apps/api/package.json");
  expect(testFiles).toContain("scripts/testing-rules.test.ts");
  expect(testFiles.some((path) => path.endsWith(".e2e.ts"))).toBe(true);
  expect(["a.spec.ts", "a_test.ts", "a_spec.js", "a.test.ts"].filter(misnamed)).toEqual([
    "a.spec.ts",
    "a_test.ts",
    "a_spec.js",
  ]);
  expect(retriesInScript('"test": "bun test --retry=2"')).toBe(true);
  // Written in two parts, so this file is not itself found.
  expect(retriesInTest(`{ ${"retry"}: 2 }`)).toBe(true);
});

test("T7: Bun tests end in .test.ts and Playwright tests in .e2e.ts", () => {
  const other = tracked.filter(misnamed);
  expect(other).toEqual([]);
});

test("T7: Playwright picks up only .e2e.ts files", () => {
  expect(read("apps/web/playwright.config.ts")).toContain('testMatch: "**/*.e2e.ts"');
});

test("T28: no test script or config retries bun test", () => {
  const retried = manifests.filter((path) => retriesInScript(read(path)));
  expect(retried).toEqual([]);
  expect(Bun.TOML.parse(read("bunfig.toml"))).not.toHaveProperty("test.retry");
});

test("T28: no test sets its own retry count", () => {
  const retried = testFiles.filter((path) => retriesInTest(read(path)));
  expect(retried).toEqual([]);
});

test("T29: Playwright forbids test.only in CI and keeps the trace of a failure without retrying", () => {
  const config = read("apps/web/playwright.config.ts");
  expect(config).toContain("forbidOnly: process.env.CI !== undefined");
  expect(config).not.toContain("retries:");
  expect(config).toContain('trace: "retain-on-failure"');
});
