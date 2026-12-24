import { defineConfig } from "@playwright/test";

// The built web server and the API together, on a Postgres, a Valkey, a PDS and an Ozone of their own, in a browser.
// stack.ts starts all of it before the first test and removes it after the last, also when one fails. It needs Docker
// and a build of web.
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.e2e.ts",
  forbidOnly: process.env.CI !== undefined,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  globalSetup: "./stack.ts",
  outputDir: "../../../../.agents/artifacts/web-and-api/results",
  use: { screenshot: "only-on-failure", trace: "retain-on-failure" },
});
