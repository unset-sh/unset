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

test("T7: Bun tests end in .test.ts and Playwright tests in .e2e.ts", () => {
  const other = tracked.filter((path) => /(\.spec|_test|_spec)\.[cm]?[jt]sx?$/.test(path));
  expect(other).toEqual([]);
});

test("T7: Playwright picks up only .e2e.ts files", () => {
  expect(read("apps/web/playwright.config.ts")).toContain('testMatch: "**/*.e2e.ts"');
});

test("T28: no test script or config retries bun test", () => {
  const retried = manifests.filter((path) => /\bbun test\b[^"]*--retry/.test(read(path)));
  expect(retried).toEqual([]);
  expect(Bun.TOML.parse(read("bunfig.toml"))).not.toHaveProperty("test.retry");
});

test("T28: no test sets its own retry count", () => {
  const retried = testFiles.filter((path) => /\bretry:\s*\d/.test(read(path)));
  expect(retried).toEqual([]);
});

test("T29: Playwright forbids test.only in CI and retries once there, keeping a trace", () => {
  const config = read("apps/web/playwright.config.ts");
  expect(config).toContain("forbidOnly: process.env.CI !== undefined");
  expect(config).toContain("retries: process.env.CI === undefined ? 0 : 1");
  expect(config).toContain('trace: "on-first-retry"');
});
