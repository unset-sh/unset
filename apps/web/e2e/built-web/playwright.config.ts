import { defineConfig } from "@playwright/test";

// Browser tests of the built web server alone, with a stand-in for the API: no stack, no accounts. passkeys.e2e.ts runs
// part of the real API and needs a Postgres. The suites that need the whole stack are in apps/web/playwright.config.ts.
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.e2e.ts",
  forbidOnly: process.env.CI !== undefined,
  workers: 1,
  outputDir: "../../../../.agents/artifacts/built-web/results",
  use: { screenshot: "only-on-failure", trace: "retain-on-failure" },
});
